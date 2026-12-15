import type { IpcRequest, IpcResult } from '@line-agent/contracts';
import type { OfficialLineUiService, UiResult } from '../../services/official-line-control/index.js';

const OFFICIAL_LINE_CONTROL_REQUEST_TYPE_LIST = [
  'officialLineControlGetState', 'officialLineControlCheckEnvironment', 'officialLineControlListChats', 'officialLineControlPreviewChatLevel',
  'officialLineControlApplyChatLevel', 'officialLineControlPreviewDefaultLevel', 'officialLineControlApplyDefaultLevel',
  'officialLineControlSetSendStopped', 'officialLineControlListPending', 'officialLineControlDecidePending', 'officialLineControlListSends',
  'officialLineControlGetCallSettings', 'officialLineControlSetCallEnabled', 'officialLineControlListCallAnswers', 'officialLineControlPreviewCallAnswer',
  'officialLineControlApplyCallAnswer', 'officialLineControlPreviewDefaultCallAnswer', 'officialLineControlApplyDefaultCallAnswer',
  'officialLineControlListCaptureDevices', 'officialLineControlApplyCaptureDevice', 'officialLineControlTestCaptureDevice',
  'officialLineControlGetVoiceSettings', 'officialLineControlSetVoiceSetting', 'officialLineControlSaveVoiceKey', 'officialLineControlClearVoiceKey',
  'officialLineControlGetVoiceDownloads', 'officialLineControlStartVoiceDownload', 'officialLineControlCancelVoiceDownload',
  'officialLineControlRemoveVoiceDownload', 'officialLineControlPlayVoiceTest', 'officialLineControlListenVoice',
] as const;

/** The request types that the official LINE control handler serves. */
export const OFFICIAL_LINE_CONTROL_REQUEST_TYPES: ReadonlySet<string> = new Set<string>(OFFICIAL_LINE_CONTROL_REQUEST_TYPE_LIST);

export type OfficialLineControlRequest = Extract<IpcRequest, { type: typeof OFFICIAL_LINE_CONTROL_REQUEST_TYPE_LIST[number] }>;

export function isOfficialLineControlRequest(request: IpcRequest): request is OfficialLineControlRequest {
  return OFFICIAL_LINE_CONTROL_REQUEST_TYPES.has(request.type);
}

/** The values that the handler reads. `service` is null in a build without the official LINE module. */
export interface OfficialLineControlDispatchDeps {
  service: () => OfficialLineUiService | null;
  failure: (requestId: string, code: string, message: string) => IpcResult;
}

/**
 * Serve one official LINE control request (renderer IPC only). The service checks every input again. A failure keeps the real code
 * (`official_line_ui_*` or the approval broker code) as the IPC code, and the code of the layer below is added to the message as `code:cause`.
 * Without the module only `officialLineControlGetState` answers (`available: false`); every other request fails with
 * `official_line_ui_unavailable`.
 */
export async function handleOfficialLineControlRequest(request: OfficialLineControlRequest, deps: OfficialLineControlDispatchDeps): Promise<IpcResult> {
  const { failure } = deps;
  const requestId = request.requestId;
  const service = deps.service();
  if (service === null) {
    if (request.type === 'officialLineControlGetState') {
      return { type: request.type, requestId, ok: true, available: false, defaultLevel: null, sendStopped: false, hasPrimaryAdmin: false, accountVerified: false };
    }
    return failure(requestId, 'official_line_ui_unavailable', 'official_line_ui_unavailable');
  }
  const fail = (result: Extract<UiResult<unknown>, { ok: false }>): IpcResult =>
    failure(requestId, result.code, result.cause ? `${result.code}:${result.cause}` : result.code);

  if (request.type === 'officialLineControlGetState') {
    const state = await service.getState();
    return state.ok ? { type: request.type, requestId, ok: true, available: true, ...state.value } : fail(state);
  }
  if (request.type === 'officialLineControlCheckEnvironment') {
    return { type: request.type, requestId, ok: true, ...await service.checkEnvironment(new AbortController().signal) };
  }
  if (request.type === 'officialLineControlListChats') {
    const listed = await service.listChats();
    return listed.ok ? { type: request.type, requestId, ok: true, chats: listed.value } : fail(listed);
  }
  if (request.type === 'officialLineControlPreviewChatLevel') {
    const preview = await service.previewChatLevel({ chatType: request.chatType, chatId: request.chatId, level: request.level });
    return preview.ok ? { type: request.type, requestId, ok: true, preview: preview.value } : fail(preview);
  }
  if (request.type === 'officialLineControlApplyChatLevel') {
    const applied = await service.applyChatLevel({ chatType: request.chatType, chatId: request.chatId, from: request.from, fromDefault: request.fromDefault,
      to: request.to, toDefault: request.toDefault });
    return applied.ok ? { type: request.type, requestId, ok: true, chat: applied.value } : fail(applied);
  }
  if (request.type === 'officialLineControlPreviewDefaultLevel') {
    const preview = await service.previewDefaultLevel({ level: request.level });
    return preview.ok ? { type: request.type, requestId, ok: true, preview: preview.value } : fail(preview);
  }
  if (request.type === 'officialLineControlApplyDefaultLevel') {
    const applied = await service.applyDefaultLevel({ from: request.from, to: request.to });
    return applied.ok ? { type: request.type, requestId, ok: true, defaultLevel: applied.value } : fail(applied);
  }
  if (request.type === 'officialLineControlSetSendStopped') {
    const set = await service.setSendStopped({ stopped: request.stopped });
    return set.ok ? { type: request.type, requestId, ok: true, sendStopped: set.value } : fail(set);
  }
  if (request.type === 'officialLineControlListPending') {
    const listed = await service.listPending();
    return listed.ok ? { type: request.type, requestId, ok: true, pending: listed.value } : fail(listed);
  }
  if (request.type === 'officialLineControlDecidePending') {
    const decided = await service.decidePending({ pendingId: request.pendingId, decision: request.decision });
    return decided.ok ? { type: request.type, requestId, ok: true, decided: true } : fail(decided);
  }
  if (request.type === 'officialLineControlGetCallSettings') {
    const settings = await service.getCallSettings();
    return settings.ok ? { type: request.type, requestId, ok: true, ...settings.value } : fail(settings);
  }
  if (request.type === 'officialLineControlSetCallEnabled') {
    const set = await service.setCallEnabled({ enabled: request.enabled });
    return set.ok ? { type: request.type, requestId, ok: true, ...set.value } : fail(set);
  }
  if (request.type === 'officialLineControlListCallAnswers') {
    const listed = await service.listCallAnswers();
    return listed.ok ? { type: request.type, requestId, ok: true, ...listed.value } : fail(listed);
  }
  if (request.type === 'officialLineControlPreviewCallAnswer') {
    const preview = await service.previewCallAnswer({ chatType: request.chatType, chatId: request.chatId, on: request.on });
    return preview.ok ? { type: request.type, requestId, ok: true, preview: preview.value } : fail(preview);
  }
  if (request.type === 'officialLineControlApplyCallAnswer') {
    const applied = await service.applyCallAnswer({ chatType: request.chatType, chatId: request.chatId, from: request.from, to: request.to });
    return applied.ok ? { type: request.type, requestId, ok: true, ...applied.value } : fail(applied);
  }
  if (request.type === 'officialLineControlPreviewDefaultCallAnswer') {
    const preview = await service.previewDefaultCallAnswer({ on: request.on });
    return preview.ok ? { type: request.type, requestId, ok: true, preview: preview.value } : fail(preview);
  }
  if (request.type === 'officialLineControlApplyDefaultCallAnswer') {
    const applied = await service.applyDefaultCallAnswer({ from: request.from, to: request.to });
    return applied.ok ? { type: request.type, requestId, ok: true, ...applied.value } : fail(applied);
  }
  if (request.type === 'officialLineControlListCaptureDevices') {
    const listed = await service.listCaptureDevices();
    return listed.ok ? { type: request.type, requestId, ok: true, ...listed.value } : fail(listed);
  }
  if (request.type === 'officialLineControlApplyCaptureDevice') {
    const applied = await service.applyCaptureDevice({ from: request.from, to: request.to });
    return applied.ok ? { type: request.type, requestId, ok: true, ...applied.value } : fail(applied);
  }
  if (request.type === 'officialLineControlTestCaptureDevice') {
    const tested = await service.testCaptureDevice({ id: request.id });
    return tested.ok ? { type: request.type, requestId, ok: true, test: tested.value } : fail(tested);
  }
  if (request.type === 'officialLineControlGetVoiceSettings') {
    const settings = await service.getVoiceSettings();
    return settings.ok ? { type: request.type, requestId, ok: true, ...settings.value } : fail(settings);
  }
  if (request.type === 'officialLineControlSetVoiceSetting') {
    const set = await service.setVoiceSetting({ name: request.name, value: request.value });
    return set.ok ? { type: request.type, requestId, ok: true, ...set.value } : fail(set);
  }
  if (request.type === 'officialLineControlSaveVoiceKey') {
    // The key is never in a result or in a failure message.
    const saved = await service.saveVoiceKey({ key: request.key });
    return saved.ok ? { type: request.type, requestId, ok: true, ...saved.value } : fail(saved);
  }
  if (request.type === 'officialLineControlClearVoiceKey') {
    const cleared = await service.clearVoiceKey();
    return cleared.ok ? { type: request.type, requestId, ok: true, ...cleared.value } : fail(cleared);
  }
  if (request.type === 'officialLineControlGetVoiceDownloads') {
    const listed = await service.getVoiceDownloads();
    return listed.ok ? { type: request.type, requestId, ok: true, ...listed.value } : fail(listed);
  }
  if (request.type === 'officialLineControlStartVoiceDownload') {
    const started = await service.startVoiceDownload({ item: request.item });
    return started.ok ? { type: request.type, requestId, ok: true, ...started.value } : fail(started);
  }
  if (request.type === 'officialLineControlCancelVoiceDownload') {
    const cancelled = await service.cancelVoiceDownload({ item: request.item });
    return cancelled.ok ? { type: request.type, requestId, ok: true, ...cancelled.value } : fail(cancelled);
  }
  if (request.type === 'officialLineControlRemoveVoiceDownload') {
    const removed = await service.removeVoiceDownload({ item: request.item });
    return removed.ok ? { type: request.type, requestId, ok: true, ...removed.value } : fail(removed);
  }
  if (request.type === 'officialLineControlPlayVoiceTest') {
    const played = await service.playVoiceTest();
    return played.ok ? { type: request.type, requestId, ok: true, play: played.value } : fail(played);
  }
  if (request.type === 'officialLineControlListenVoice') {
    const played = await service.listenVoice();
    return played.ok ? { type: request.type, requestId, ok: true, play: played.value } : fail(played);
  }
  const filter = request.filter;
  const sends = await service.listSends(filter ? { filter: {
    ...(filter.from !== undefined ? { from: filter.from } : {}), ...(filter.to !== undefined ? { to: filter.to } : {}),
    ...(filter.chat !== undefined ? { chat: filter.chat } : {}) } } : {});
  return sends.ok ? { type: request.type, requestId, ok: true, sends: sends.value } : fail(sends);
}
