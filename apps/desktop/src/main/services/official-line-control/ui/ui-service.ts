// Desktop settings page of the official LINE control (spec: 介面). The renderer is the only caller; no MCP tool reaches this service.
// It reads and writes levels, the default level and the stop switch through the store, lists and decides approvals through the approval
// broker, and shows the send log. Level changes have two steps as LineBridge F6 〈變更確認〉 has: a preview (no write) and an apply that
// writes only when the value that the user saw is still the stored value. The stop switch is one step.
// It makes no UIA call itself; the environment check runs inside the UIA lock through the injected checker.
// Port of LineBridge `dashboard-ipc.ts`. Differences: the store is asynchronous (Promises) and PostgreSQL; the chat list is the list of the
// Primary Admin account; an Agent chat is flagged and its level cannot be set; the version status and the account gate are new; a result
// after a write that succeeded holds the written value and never a failure of a later read.
import type { EnvironmentChecker } from '../../official-line-uia/index.js';
import type { ApprovalBroker, PendingSendView } from '../permissions/approval-broker.js';
import { effectiveLevel } from '../permissions/policy.js';
import type { UiaLock } from '../system/uia-lock.js';
import type { OfficialLineChatType, OfficialLineLevel } from '../types.js';
import { isOfficialLineChatType, isOfficialLineLevel } from '../types.js';
import { countDefaultFollowers, filterTimeMs, pendingItemsView, toUiChat, type PendingItemView, type SettingChange, type UiChatRow } from './ui-model.js';
import { createVoiceUi, type OfficialLineUiVoiceDeps, type VoiceUi } from './ui-voice.js';

/** The id that the capture device setting holds for the system default speaker (the value that LineMedia.exe accepts). */
const SYSTEM_DEFAULT_CAPTURE_DEVICE = 'default';

/**
 * Error codes of the settings page service. The code of the layer below is in `cause`; approval codes of the broker pass through unchanged.
 * - `official_line_ui_no_account`: no Primary Admin account that is not paused.
 * - `official_line_ui_invalid_input`: an input is not valid (level, chat type, chat id, filter time).
 * - `official_line_ui_chat_not_found`: the account has no such chat.
 * - `official_line_ui_agent_chat`: the chat is an Agent chat; its level cannot be set.
 * - `official_line_ui_changed`: the stored value is not the value that the user saw in the preview. Nothing was written.
 * - `official_line_ui_read_failed`, `official_line_ui_write_failed`: the store failed (`cause` has the code of the store error).
 *   After a write that succeeded, no read failure changes the result: the result then holds the written value.
 *   Two exceptions: `applyCallAnswer` and `applyDefaultCallAnswer` return the whole list of call answers, and the code cannot build it from the
 *   written value alone (that would invent data). A failed read of the list after the write then gives `official_line_ui_read_failed`
 *   although the write succeeded; the page reloads the list after any failure.
 * - `official_line_ui_call_unavailable`: this build has no call settings (`deps.call` is not set).
 * - `official_line_ui_voice_unavailable`: this build has no call voice service settings (`deps.voice` is not set).
 * - `official_line_ui_capture_equals_voice_output`: the new capture device is the voice output device.
 * - `official_line_ui_voice_output_is_capture`: the new voice output device is the capture device.
 * The voice part also gives its own real codes: `voice_download_busy`, `voice_call_active`.
 * Approval: `official_line_approval_not_pending`, `official_line_approval_expired`, `official_line_approval_store_failed` (broker codes).
 */
export const OFFICIAL_LINE_UI_ERROR_CODES = ['official_line_ui_no_account', 'official_line_ui_invalid_input', 'official_line_ui_chat_not_found',
  'official_line_ui_agent_chat', 'official_line_ui_changed', 'official_line_ui_read_failed', 'official_line_ui_write_failed',
  'official_line_ui_call_unavailable', 'official_line_ui_voice_unavailable', 'official_line_ui_capture_equals_voice_output',
  'official_line_ui_voice_output_is_capture'] as const;
export type OfficialLineUiErrorCode = typeof OFFICIAL_LINE_UI_ERROR_CODES[number];
export type UiResult<T> = { ok: true; value: T } | { ok: false; code: string; cause?: string };

export interface OfficialLineUiStore {
  findPrimaryAdminAccountId(): Promise<string | null>;
  listUiChats(accountId: string): Promise<Array<{ chatType: OfficialLineChatType; chatId: string; title: string; unreadCount: number;
    latestMessageAt: string | null; level: OfficialLineLevel | null; isAgentChat: boolean }>>;
  getUiChat(accountId: string, chatType: string, chatId: string): Promise<{ chatType: OfficialLineChatType; chatId: string; title: string; unreadCount: number;
    latestMessageAt: string | null; level: OfficialLineLevel | null; isAgentChat: boolean } | null>;
  setLevel(accountId: string, chatType: OfficialLineChatType, chatId: string, level: OfficialLineLevel): Promise<void>;
  clearLevel(accountId: string, chatType: OfficialLineChatType, chatId: string): Promise<boolean>;
  getDefaultLevel(): Promise<OfficialLineLevel>;
  setDefaultLevel(level: OfficialLineLevel): Promise<void>;
  isSendStopped(): Promise<boolean>;
  setSendStopped(stopped: boolean): Promise<void>;
  getChatTitle(accountId: string, chatType: string, chatId: string): Promise<string>;
  listUiSends(input: { limit: number; from?: number; to?: number; chat?: string }): Promise<Array<{ sendId: string; createdAt: string; chatType: OfficialLineChatType;
    chatId: string; title: string; action: 'send' | 'delete'; itemKind: 'text' | 'image' | 'file' | 'delete';
    status: 'sent' | 'failed' | 'unknown' | 'denied' | 'rejected' | 'expired' | 'skipped'; errorCode: string | null;
    origin: 'internal_job' | 'ui' | 'external_client' | 'acp_bot'; targetMessageId: string | null }>>;
}

/** The call settings of the page (port of the call answer, default call answer and capture device handlers of LineBridge `agent-ipc.ts`). */
export interface OfficialLineUiCallStore {
  isCallEnabled(): Promise<boolean>;
  setCallEnabled(on: boolean): Promise<void>;
  getCallAnswer(accountId: string, chatType: string, chatId: string): Promise<boolean | null>;
  setCallAnswer(accountId: string, chatType: string, chatId: string, on: boolean | null): Promise<void>;
  listCallAnswer(accountId: string): Promise<Array<{ chatType: string; chatId: string; on: boolean }>>;
  getDefaultCallAnswer(): Promise<boolean>;
  setDefaultCallAnswer(on: boolean): Promise<void>;
  getCaptureDevice(): Promise<string | null>;
  setCaptureDevice(id: string | null): Promise<void>;
}

export interface OfficialLineUiCallDeps {
  store: OfficialLineUiCallStore;
  /** Starts (true) or stops (false) the call feature. Called after the setting is written. It never rejects; a throw is ignored. */
  applyEnabled(on: boolean): Promise<void>;
  /** The playback devices; null when the media program gave no list. */
  listDevices(): Promise<Array<{ id: string; name: string; isDefault: boolean }> | null>;
  /** The peak (0 to 1) of a recording of the device, or the real code of the media program. */
  testDevice(id: string): Promise<{ ok: true; peak: number } | { ok: false; code: string }>;
}

export interface OfficialLineCallAnswerList { defaultOn: boolean; items: Array<{ chatType: OfficialLineChatType; chatId: string; on: boolean }> }
export interface OfficialLineCaptureDeviceList { selected: string | null; devices: Array<{ id: string; name: string; isDefault: boolean }> }

export interface OfficialLineUiDeps {
  store: OfficialLineUiStore;
  /** The call settings. Not set in a build without the call feature. */
  call?: OfficialLineUiCallDeps;
  /** The call voice service settings. Needs `call` (the device list and the capture device). Not set when the build has no voice service. */
  voice?: OfficialLineUiVoiceDeps;
  broker: Pick<ApprovalBroker, 'listPending' | 'approve' | 'reject'>;
  /** The account gate of the dispatchers (the same function). */
  isAccountVerified(accountId: string): Promise<boolean>;
  environment: EnvironmentChecker;
  /** The one UIA lock of the module: the environment check never overlaps a send, a delete or a find. */
  lock: UiaLock;
  /**
   * Called after a change was written (the assembly point writes the operational audit row). It never changes the result; a throw is ignored.
   * `accountId` is the Primary Admin account (null when the account cannot be read for a change of the default level or of the stop switch).
   */
  onSettingChanged?(change: SettingChange, accountId: string | null): void;
  sendLogLimit: number;
  sendLogFilteredLimit: number;
}

export interface OfficialLineUiState {
  defaultLevel: OfficialLineLevel;
  sendStopped: boolean;
  hasPrimaryAdmin: boolean;
  accountVerified: boolean;
}

/** `supported` true: the check passed. `profileVersion` and `measured` are set only then. */
export interface OfficialLineEnvironmentStatus {
  supported: boolean; version: string | null; profileVersion: string | null; measured: boolean | null; code: string | null; cause: string | null;
}

export interface OfficialLineUiPending {
  pendingId: string;
  chatType: OfficialLineChatType;
  chatId: string;
  title: string;
  action: 'send' | 'delete';
  items: PendingItemView[];
  createdAt: number;
  expiresAt: number;
}

export interface OfficialLineChatLevelPreview { chatType: OfficialLineChatType; chatId: string; title: string; from: OfficialLineLevel; fromDefault: boolean;
  to: OfficialLineLevel; toDefault: boolean }

export interface OfficialLineCallAnswerPreview { chatType: OfficialLineChatType; chatId: string; title: string; from: boolean | null; to: boolean | null; defaultOn: boolean }

export interface OfficialLineUiService {
  getState(): Promise<UiResult<OfficialLineUiState>>;
  checkEnvironment(signal: AbortSignal): Promise<OfficialLineEnvironmentStatus>;
  listChats(): Promise<UiResult<UiChatRow[]>>;
  previewChatLevel(input: { chatType: string; chatId: string; level: string }): Promise<UiResult<OfficialLineChatLevelPreview>>;
  applyChatLevel(input: { chatType: string; chatId: string; from: string; fromDefault: boolean; to: string; toDefault: boolean }): Promise<UiResult<UiChatRow>>;
  previewDefaultLevel(input: { level: string }): Promise<UiResult<{ from: OfficialLineLevel; to: OfficialLineLevel; affected: number }>>;
  applyDefaultLevel(input: { from: string; to: string }): Promise<UiResult<OfficialLineLevel>>;
  setSendStopped(input: { stopped: boolean }): Promise<UiResult<boolean>>;
  getCallSettings(): Promise<UiResult<{ enabled: boolean }>>;
  setCallEnabled(input: { enabled: boolean }): Promise<UiResult<{ enabled: boolean }>>;
  listCallAnswers(): Promise<UiResult<OfficialLineCallAnswerList>>;
  previewCallAnswer(input: { chatType: string; chatId: string; on: boolean | null }): Promise<UiResult<OfficialLineCallAnswerPreview>>;
  applyCallAnswer(input: { chatType: string; chatId: string; from: boolean | null; to: boolean | null }): Promise<UiResult<OfficialLineCallAnswerList>>;
  previewDefaultCallAnswer(input: { on: boolean }): Promise<UiResult<{ from: boolean; to: boolean; affected: number }>>;
  applyDefaultCallAnswer(input: { from: boolean; to: boolean }): Promise<UiResult<OfficialLineCallAnswerList>>;
  listCaptureDevices(): Promise<UiResult<OfficialLineCaptureDeviceList>>;
  applyCaptureDevice(input: { from: string | null; to: string }): Promise<UiResult<OfficialLineCaptureDeviceList>>;
  testCaptureDevice(input: { id: string }): Promise<UiResult<{ ok: true; peak: number } | { ok: false; code: string }>>;
  getVoiceSettings: VoiceUi['getVoiceSettings'];
  setVoiceSetting: VoiceUi['setVoiceSetting'];
  saveVoiceKey: VoiceUi['saveVoiceKey'];
  clearVoiceKey: VoiceUi['clearVoiceKey'];
  getVoiceDownloads: VoiceUi['getVoiceDownloads'];
  startVoiceDownload: VoiceUi['startVoiceDownload'];
  cancelVoiceDownload: VoiceUi['cancelVoiceDownload'];
  removeVoiceDownload: VoiceUi['removeVoiceDownload'];
  playVoiceTest: VoiceUi['playVoiceTest'];
  listenVoice: VoiceUi['listenVoice'];
  /** Aborts the voice downloads that this service started (app quit). */
  stopVoice(): void;
  listPending(): Promise<UiResult<OfficialLineUiPending[]>>;
  decidePending(input: { pendingId: string; decision: 'approve' | 'reject' }): Promise<UiResult<true>>;
  listSends(input: { filter?: { from?: string; to?: string; chat?: string } }): Promise<UiResult<Awaited<ReturnType<OfficialLineUiStore['listUiSends']>>>>;
}

/** The code of an error from the layer below (a string that looks like a code; never message content). */
function causeOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(code)) return code;
  const message = error instanceof Error ? error.message : null;
  return message && /^[a-z][a-z0-9_]{0,63}$/.test(message) ? message : undefined;
}

function failed<T>(code: OfficialLineUiErrorCode, error?: unknown): UiResult<T> {
  const cause = error === undefined ? undefined : causeOf(error);
  return { ok: false, code, ...(cause ? { cause } : {}) };
}

export function createOfficialLineUiService(deps: OfficialLineUiDeps): OfficialLineUiService {
  const { store } = deps;
  const notify = (change: SettingChange, accountId: string | null): void => {
    try { deps.onSettingChanged?.(change, accountId); } catch { /* the audit row never changes the result of a change that is written */ }
  };
  /** The Primary Admin account for the audit row of a global change; null when it cannot be read (the change is written already). */
  const auditAccount = async (): Promise<string | null> => {
    try { return await store.findPrimaryAdminAccountId(); } catch { return null; }
  };

  /** The account, or the failure result. */
  const account = async (): Promise<UiResult<string>> => {
    let accountId: string | null;
    try { accountId = await store.findPrimaryAdminAccountId(); } catch (error) { return failed('official_line_ui_read_failed', error); }
    return accountId === null ? failed('official_line_ui_no_account') : { ok: true, value: accountId };
  };

  const chatInput = (chatType: unknown, chatId: unknown): { chatType: OfficialLineChatType; chatId: string } | null =>
    isOfficialLineChatType(chatType) && typeof chatId === 'string' && chatId.length > 0 ? { chatType, chatId } : null;

  const chatKey = (chatType: string, chatId: string): string => `${chatType}\u0000${chatId}`;
  const validDeviceId = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= 512 && ![...value].some((char) => (char.codePointAt(0) ?? 0) < 0x20);

  /** The default call answer and the chats that have their own call answer. No account: no item. */
  const callAnswerList = async (call: OfficialLineUiCallDeps): Promise<UiResult<OfficialLineCallAnswerList>> => {
    try {
      const defaultOn = await call.store.getDefaultCallAnswer();
      const accountId = await store.findPrimaryAdminAccountId();
      const rows = accountId === null ? [] : await call.store.listCallAnswer(accountId);
      return { ok: true, value: { defaultOn, items: rows.filter((row): row is typeof row & { chatType: OfficialLineChatType } => isOfficialLineChatType(row.chatType)) } };
    } catch (error) { return failed('official_line_ui_read_failed', error); }
  };

  /**
   * The devices and the stored device. The media program gives `null` when it gave no list (a resource check that failed, a start that failed,
   * an output that is not a list): the media client has no finer code for it, so the real code is `media_unavailable` as the cause.
   */
  const captureDeviceList = async (call: OfficialLineUiCallDeps): Promise<UiResult<OfficialLineCaptureDeviceList>> => {
    try {
      const devices = await call.listDevices();
      if (devices === null) return { ok: false, code: 'official_line_ui_read_failed', cause: 'media_unavailable' };
      return { ok: true, value: { selected: await call.store.getCaptureDevice(), devices } };
    } catch (error) { return failed('official_line_ui_read_failed', error); }
  };

  // The voice part. Without `deps.call` or `deps.voice` every voice request fails with `official_line_ui_voice_unavailable`.
  const voiceUi: VoiceUi | null = deps.call && deps.voice ? createVoiceUi({
    voice: deps.voice,
    call: { listDevices: () => deps.call!.listDevices(), getCaptureDevice: () => deps.call!.store.getCaptureDevice() },
    notify: async (change) => { notify(change, await auditAccount()); },
  }) : null;
  const unavailable = (): UiResult<never> => ({ ok: false, code: 'official_line_ui_voice_unavailable' });

  return {
    getVoiceSettings: () => voiceUi ? voiceUi.getVoiceSettings() : Promise.resolve(unavailable()),
    setVoiceSetting: (input) => voiceUi ? voiceUi.setVoiceSetting(input) : Promise.resolve(unavailable()),
    saveVoiceKey: (input) => voiceUi ? voiceUi.saveVoiceKey(input) : Promise.resolve(unavailable()),
    clearVoiceKey: () => voiceUi ? voiceUi.clearVoiceKey() : Promise.resolve(unavailable()),
    getVoiceDownloads: () => voiceUi ? voiceUi.getVoiceDownloads() : Promise.resolve(unavailable()),
    startVoiceDownload: (input) => voiceUi ? voiceUi.startVoiceDownload(input) : Promise.resolve(unavailable()),
    cancelVoiceDownload: (input) => voiceUi ? voiceUi.cancelVoiceDownload(input) : Promise.resolve(unavailable()),
    removeVoiceDownload: (input) => voiceUi ? voiceUi.removeVoiceDownload(input) : Promise.resolve(unavailable()),
    playVoiceTest: () => voiceUi ? voiceUi.playVoiceTest() : Promise.resolve(unavailable()),
    listenVoice: () => voiceUi ? voiceUi.listenVoice() : Promise.resolve(unavailable()),
    stopVoice: () => { voiceUi?.stop(); },

    async getState() {
      try {
        const accountId = await store.findPrimaryAdminAccountId();
        const [defaultLevel, sendStopped] = await Promise.all([store.getDefaultLevel(), store.isSendStopped()]);
        const accountVerified = accountId === null ? false : await deps.isAccountVerified(accountId).catch(() => false);
        return { ok: true, value: { defaultLevel, sendStopped, hasPrimaryAdmin: accountId !== null, accountVerified } };
      } catch (error) { return failed('official_line_ui_read_failed', error); }
    },

    async checkEnvironment(signal) {
      // The check shares the one UIA lock: it waits for a running operation and no operation starts while it runs.
      let checked;
      try {
        const locked = await deps.lock.runExclusive(() => deps.environment.check(signal), signal);
        if (!locked.ok) return { supported: false, version: null, profileVersion: null, measured: null, code: locked.code, cause: null };
        checked = locked.value;
      } catch (error) {
        return { supported: false, version: null, profileVersion: null, measured: null, code: 'environment_check_failed', cause: causeOf(error) ?? null };
      }
      if (checked.ok) {
        return { supported: true, version: checked.version, profileVersion: checked.profileVersion, measured: checked.measured, code: null, cause: null };
      }
      return { supported: false, version: checked.version ?? null, profileVersion: null, measured: null, code: checked.code, cause: checked.cause ?? null };
    },

    async listChats() {
      const found = await account();
      if (!found.ok) return found.code === 'official_line_ui_no_account' ? { ok: true, value: [] } : found;
      try {
        const defaultLevel = await store.getDefaultLevel();
        return { ok: true, value: (await store.listUiChats(found.value)).map((chat) => toUiChat(chat, defaultLevel)) };
      } catch (error) { return failed('official_line_ui_read_failed', error); }
    },

    async previewChatLevel(input) {
      const target = chatInput(input.chatType, input.chatId);
      const choice = input.level;
      if (!target || (choice !== 'default' && !isOfficialLineLevel(choice))) return failed('official_line_ui_invalid_input');
      const found = await account();
      if (!found.ok) return found;
      try {
        const chat = await store.getUiChat(found.value, target.chatType, target.chatId);
        if (!chat) return failed('official_line_ui_chat_not_found');
        if (chat.isAgentChat) return failed('official_line_ui_agent_chat');
        const defaultLevel = await store.getDefaultLevel();
        const toDefault = choice === 'default';
        return { ok: true, value: { chatType: target.chatType, chatId: target.chatId, title: chat.title, from: effectiveLevel(chat.level, defaultLevel),
          fromDefault: chat.level === null, to: toDefault ? defaultLevel : choice, toDefault } };
      } catch (error) { return failed('official_line_ui_read_failed', error); }
    },

    async applyChatLevel(input) {
      const target = chatInput(input.chatType, input.chatId);
      if (!target || !isOfficialLineLevel(input.from) || !isOfficialLineLevel(input.to)) return failed('official_line_ui_invalid_input');
      const { from, fromDefault, to, toDefault } = input;
      const found = await account();
      if (!found.ok) return found;
      let current;
      let defaultLevel: OfficialLineLevel;
      try {
        current = await store.getUiChat(found.value, target.chatType, target.chatId);
        defaultLevel = await store.getDefaultLevel();
      } catch (error) { return failed('official_line_ui_read_failed', error); }
      if (!current) return failed('official_line_ui_chat_not_found');
      if (current.isAgentChat) return failed('official_line_ui_agent_chat');
      // The own level or the default level changed after the preview: the dialog showed a change that is not true any more.
      if (effectiveLevel(current.level, defaultLevel) !== from || (current.level === null) !== fromDefault || (toDefault && to !== defaultLevel)) {
        return failed('official_line_ui_changed');
      }
      try {
        if (toDefault) await store.clearLevel(found.value, target.chatType, target.chatId);
        else await store.setLevel(found.value, target.chatType, target.chatId, to);
      } catch (error) { return failed('official_line_ui_write_failed', error); }
      notify({ kind: 'chat_level', from: fromDefault ? 'default' : from, to: toDefault ? 'default' : to }, found.value);
      // The change is written: a read after it never turns the result into a failure. If the read fails (or the row is gone), the row is built
      // from the chat that was read before the write and the level that was written.
      const written = { ...current, level: toDefault ? null : to };
      try {
        const updated = await store.getUiChat(found.value, target.chatType, target.chatId);
        return { ok: true, value: toUiChat(updated ?? written, await store.getDefaultLevel()) };
      } catch { return { ok: true, value: toUiChat(written, defaultLevel) }; }
    },

    async previewDefaultLevel(input) {
      if (!isOfficialLineLevel(input.level)) return failed('official_line_ui_invalid_input');
      const found = await account();
      try {
        const from = await store.getDefaultLevel();
        // Without an account no chat follows the default level.
        const affected = found.ok ? countDefaultFollowers(await store.listUiChats(found.value)) : 0;
        return { ok: true, value: { from, to: input.level, affected } };
      } catch (error) { return failed('official_line_ui_read_failed', error); }
    },

    async applyDefaultLevel(input) {
      if (!isOfficialLineLevel(input.from) || !isOfficialLineLevel(input.to)) return failed('official_line_ui_invalid_input');
      let current: OfficialLineLevel;
      try { current = await store.getDefaultLevel(); } catch (error) { return failed('official_line_ui_read_failed', error); }
      if (current !== input.from) return failed('official_line_ui_changed');
      try { await store.setDefaultLevel(input.to); } catch (error) { return failed('official_line_ui_write_failed', error); }
      notify({ kind: 'default_level', from: input.from, to: input.to }, await auditAccount());
      // The change is written: the result is the written level (no read after the write).
      return { ok: true, value: input.to };
    },

    async setSendStopped(input) {
      if (typeof input.stopped !== 'boolean') return failed('official_line_ui_invalid_input');
      try { await store.setSendStopped(input.stopped); } catch (error) { return failed('official_line_ui_write_failed', error); }
      notify({ kind: 'send_stopped', to: input.stopped }, await auditAccount());
      // The change is written: the result is the written value (no read after the write).
      return { ok: true, value: input.stopped };
    },

    async getCallSettings() {
      const call = deps.call;
      if (!call) return failed('official_line_ui_call_unavailable');
      try { return { ok: true, value: { enabled: await call.store.isCallEnabled() } }; } catch (error) { return failed('official_line_ui_read_failed', error); }
    },

    async setCallEnabled(input) {
      const call = deps.call;
      if (!call) return failed('official_line_ui_call_unavailable');
      if (typeof input.enabled !== 'boolean') return failed('official_line_ui_invalid_input');
      try { await call.store.setCallEnabled(input.enabled); } catch (error) { return failed('official_line_ui_write_failed', error); }
      notify({ kind: 'call_enabled', to: input.enabled }, await auditAccount());
      // The feature starts or stops after the write. A failure of the start is reported by the assembly point (operational audit); it never changes the result.
      try { await call.applyEnabled(input.enabled); } catch { /* reported by the assembly point */ }
      // The page shows the stored value. If the read fails, the written value is the stored value.
      try { return { ok: true, value: { enabled: await call.store.isCallEnabled() } }; } catch { return { ok: true, value: { enabled: input.enabled } }; }
    },

    async listCallAnswers() {
      const call = deps.call;
      if (!call) return failed('official_line_ui_call_unavailable');
      return callAnswerList(call);
    },

    async previewCallAnswer(input) {
      const call = deps.call;
      if (!call) return failed('official_line_ui_call_unavailable');
      const target = chatInput(input.chatType, input.chatId);
      if (!target || (input.on !== null && typeof input.on !== 'boolean')) return failed('official_line_ui_invalid_input');
      const found = await account();
      if (!found.ok) return found;
      try {
        const chat = await store.getUiChat(found.value, target.chatType, target.chatId);
        if (!chat) return failed('official_line_ui_chat_not_found');
        const from = await call.store.getCallAnswer(found.value, target.chatType, target.chatId);
        if (from === input.on) return failed('official_line_ui_invalid_input');
        return { ok: true, value: { chatType: target.chatType, chatId: target.chatId, title: chat.title, from, to: input.on,
          defaultOn: await call.store.getDefaultCallAnswer() } };
      } catch (error) { return failed('official_line_ui_read_failed', error); }
    },

    async applyCallAnswer(input) {
      const call = deps.call;
      if (!call) return failed('official_line_ui_call_unavailable');
      const target = chatInput(input.chatType, input.chatId);
      const nullableBoolean = (value: unknown): value is boolean | null => value === null || typeof value === 'boolean';
      if (!target || !nullableBoolean(input.from) || !nullableBoolean(input.to) || input.from === input.to) return failed('official_line_ui_invalid_input');
      const { from, to } = input;
      const found = await account();
      if (!found.ok) return found;
      try {
        if (await store.getUiChat(found.value, target.chatType, target.chatId) === null) return failed('official_line_ui_chat_not_found');
        // The dialog showed "from -> to"; a value that is not `from` any more means the answer was changed after the preview.
        if (await call.store.getCallAnswer(found.value, target.chatType, target.chatId) !== from) return failed('official_line_ui_changed');
      } catch (error) { return failed('official_line_ui_read_failed', error); }
      try { await call.store.setCallAnswer(found.value, target.chatType, target.chatId, to); } catch (error) { return failed('official_line_ui_write_failed', error); }
      const word = (value: boolean | null): 'on' | 'off' | 'default' => (value === null ? 'default' : value ? 'on' : 'off');
      notify({ kind: 'chat_call_answer', from: word(from), to: word(to) }, found.value);
      return callAnswerList(call);
    },

    async previewDefaultCallAnswer(input) {
      const call = deps.call;
      if (!call) return failed('official_line_ui_call_unavailable');
      if (typeof input.on !== 'boolean') return failed('official_line_ui_invalid_input');
      const found = await account();
      // Only "no account" gives 0 affected chats. A failed read of the account is a failure.
      if (!found.ok && found.code !== 'official_line_ui_no_account') return found;
      try {
        const from = await call.store.getDefaultCallAnswer();
        if (from === input.on) return failed('official_line_ui_invalid_input');
        // Without an account no chat follows the default call answer. A chat that has no call answer of its own follows it.
        let affected = 0;
        if (found.ok) {
          const own = new Set((await call.store.listCallAnswer(found.value)).map((item) => chatKey(item.chatType, item.chatId)));
          affected = (await store.listUiChats(found.value)).filter((chat) => !own.has(chatKey(chat.chatType, chat.chatId))).length;
        }
        return { ok: true, value: { from, to: input.on, affected } };
      } catch (error) { return failed('official_line_ui_read_failed', error); }
    },

    async applyDefaultCallAnswer(input) {
      const call = deps.call;
      if (!call) return failed('official_line_ui_call_unavailable');
      if (typeof input.from !== 'boolean' || typeof input.to !== 'boolean' || input.from === input.to) return failed('official_line_ui_invalid_input');
      let current: boolean;
      try { current = await call.store.getDefaultCallAnswer(); } catch (error) { return failed('official_line_ui_read_failed', error); }
      if (current !== input.from) return failed('official_line_ui_changed');
      try { await call.store.setDefaultCallAnswer(input.to); } catch (error) { return failed('official_line_ui_write_failed', error); }
      notify({ kind: 'default_call_answer', from: input.from ? 'on' : 'off', to: input.to ? 'on' : 'off' }, await auditAccount());
      return callAnswerList(call);
    },

    async listCaptureDevices() {
      const call = deps.call;
      if (!call) return failed('official_line_ui_call_unavailable');
      return captureDeviceList(call);
    },

    async applyCaptureDevice(input) {
      const call = deps.call;
      if (!call) return failed('official_line_ui_call_unavailable');
      if (!validDeviceId(input.to) || (input.from !== null && !validDeviceId(input.from)) || input.from === input.to) return failed('official_line_ui_invalid_input');
      const listed = await captureDeviceList(call);
      if (!listed.ok) return listed;
      if (input.to !== SYSTEM_DEFAULT_CAPTURE_DEVICE && !listed.value.devices.some((device) => device.id === input.to)) return failed('official_line_ui_invalid_input');
      // The dialog showed "from -> to"; a stored device that is not `from` any more means the device was changed after the page read it.
      if (listed.value.selected !== input.from) return failed('official_line_ui_changed');
      // The voice output device is never the capture device. The capture device `default` is the device that the media program flags as the system default.
      if (deps.voice) {
        let output: string | null;
        try { output = (await deps.voice.settings.getVoiceSettings()).outputDevice; } catch (error) { return failed('official_line_ui_read_failed', error); }
        if (output !== null && (output === input.to
          || (input.to === SYSTEM_DEFAULT_CAPTURE_DEVICE && listed.value.devices.some((device) => device.id === output && device.isDefault)))) {
          return failed('official_line_ui_capture_equals_voice_output');
        }
      }
      try { await call.store.setCaptureDevice(input.to); } catch (error) { return failed('official_line_ui_write_failed', error); }
      notify({ kind: 'capture_device', to: 'set' }, await auditAccount());
      return { ok: true, value: { ...listed.value, selected: input.to } };
    },

    async testCaptureDevice(input) {
      const call = deps.call;
      if (!call) return failed('official_line_ui_call_unavailable');
      if (!validDeviceId(input.id)) return failed('official_line_ui_invalid_input');
      try { return { ok: true, value: await call.testDevice(input.id) }; } catch { return { ok: true, value: { ok: false, code: 'media_failed' } }; }
    },

    async listPending() {
      try {
        const views: PendingSendView[] = deps.broker.listPending();
        const rows = await Promise.all(views.map(async (view): Promise<OfficialLineUiPending> => ({
          pendingId: view.id, chatType: view.chatType, chatId: view.chatId,
          // A title that cannot be read leaves the card with an empty title (the page shows the chat type name).
          title: await store.getChatTitle(view.accountId, view.chatType, view.chatId).catch(() => ''),
          action: view.action, items: pendingItemsView(view.items), createdAt: view.createdAt, expiresAt: view.expiresAt })));
        return { ok: true, value: rows };
      } catch (error) { return failed('official_line_ui_read_failed', error); }
    },

    async decidePending(input) {
      let result;
      try {
        result = input.decision === 'approve' ? await deps.broker.approve(input.pendingId) : await deps.broker.reject(input.pendingId);
      } catch (error) { return failed('official_line_ui_write_failed', error); }
      if (result.ok) return { ok: true, value: true };
      // The broker code passes through unchanged (not_pending, expired, store_failed with its cause).
      return { ok: false, code: result.code, ...('cause' in result && result.cause ? { cause: result.cause } : {}) };
    },

    async listSends(input) {
      const filter = input.filter ?? {};
      const from = filterTimeMs(filter.from);
      const to = filterTimeMs(filter.to);
      if ((filter.from !== undefined && from === null) || (filter.to !== undefined && to === null)) return failed('official_line_ui_invalid_input');
      const chat = filter.chat?.trim();
      const filtered = from !== null || to !== null || (chat !== undefined && chat.length > 0);
      try {
        return { ok: true, value: await store.listUiSends({ limit: filtered ? deps.sendLogFilteredLimit : deps.sendLogLimit,
          ...(from !== null ? { from } : {}), ...(to !== null ? { to } : {}), ...(chat ? { chat } : {}) }) };
      } catch (error) { return failed('official_line_ui_read_failed', error); }
    },
  };
}
