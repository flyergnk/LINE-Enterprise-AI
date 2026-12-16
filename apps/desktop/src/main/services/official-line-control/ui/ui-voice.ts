// Voice service part of the desktop settings page (docs/architecture/official-line-call-voice.md, 設定).
// It reads and writes the voice settings, the OpenAI key and the downloads of the local route, and runs the two output tests.
// It imports no other module of the app: the assembly point gives the ports below. The key is never returned, logged or put in an audit code.
import {
  OFFICIAL_LINE_VOICE_ANSWER_DELAY_MAX_MS as VOICE_ANSWER_DELAY_MAX_MS, OFFICIAL_LINE_VOICE_ITEMS as VOICE_ITEMS,
  OFFICIAL_LINE_VOICE_LOCAL_MODELS as VOICE_LOCAL_MODELS, OFFICIAL_LINE_VOICE_OPENAI_MODELS as VOICE_OPENAI_MODELS,
  OFFICIAL_LINE_VOICE_ROUTES as VOICE_ROUTES, OFFICIAL_LINE_VOICE_WHISPER_BACKENDS as VOICE_WHISPER_BACKENDS,
  OFFICIAL_LINE_VOICE_CALL_AGENT_MODELS as VOICE_CALL_AGENT_MODELS,
} from '@line-agent/contracts';
import type { SettingChange } from './ui-model.js';

/** The id that the media program accepts for the system default playback device. */
const SYSTEM_DEFAULT_DEVICE = 'default';
/** The limits of the result schema (packages/contracts/src/official-line-control.ts). An entry that is longer is not listed. */
const DEVICE_ID_MAX = 512;
const DEVICE_NAME_MAX = 1024;
const VOICE_NAME_MAX = 256;
const VOICE_CULTURE_MAX = 64;
/** The page read waits at most this long for the readiness check. */
const READY_CHECK_LIMIT_MS = 3_000;
const CODE_PATTERN =/^[A-Za-z0-9_:.-]{1,200}$/;

export type VoiceUiItem = typeof VOICE_ITEMS[number];

export interface VoiceUiSettings {
  route: typeof VOICE_ROUTES[number];
  answerDelayMs: number;
  outputDevice: string | null;
  openaiModel: typeof VOICE_OPENAI_MODELS[number];
  localModel: typeof VOICE_LOCAL_MODELS[number];
  ttsVoice: string;
  whisperBackend: typeof VOICE_WHISPER_BACKENDS[number];
  callAgentModel: typeof VOICE_CALL_AGENT_MODELS[number];
}
export type VoiceUiSettingName = keyof VoiceUiSettings;

export interface VoiceUiDownload {
  item: VoiceUiItem;
  status: 'absent' | 'present' | 'downloading' | 'checking' | 'failed';
  code: string | null;
  receivedBytes: number;
  totalBytes: number;
}

export type VoiceUiPlay = { ok: true } | { ok: false; code: string };

export interface VoiceUiView extends VoiceUiSettings {
  hasKey: boolean;
  downloads: VoiceUiDownload[];
  devices: Array<{ id: string; name: string; isDefault: boolean }> | null;
  outputIsCapture: boolean;
  voices: Array<{ name: string; culture: string }> | null;
  gpu: { nvidia: boolean; driverOk: boolean; name: string | null; driver: string | null };
  notReady: string | null;
}

/** The ports of the voice part. The assembly point builds them from the call repository, the key store, the downloads and the media client. */
export interface OfficialLineUiVoiceDeps {
  settings: {
    getVoiceSettings(): Promise<VoiceUiSettings>;
    /** The store checks the value again and throws when it is not valid. */
    setVoiceSetting(name: VoiceUiSettingName, value: string | number): Promise<void>;
  };
  key: { save(key: string): Promise<boolean>; remove(): Promise<void>; has(): Promise<boolean> };
  downloads: {
    /**
     * Never waits for a SHA-256 check: a file that is not verified yet has the status `checking`. Only the program and `selectedModel`
     * (the local model of the settings) are checked in the background.
     */
    status(selectedModel?: string): Promise<Record<VoiceUiItem, { status: string; receivedBytes: number; totalBytes: number }>>;
    /** Starts a download. The promise ends when the download ends. It rejects with an error that has a `code`. */
    download(item: VoiceUiItem, signal: AbortSignal): Promise<void>;
    remove(item: VoiceUiItem): Promise<void>;
  };
  /** The NVIDIA GPU of this computer (no network request). Absent: no GPU is reported. */
  gpu?(): Promise<{ nvidia: boolean; driverOk: boolean; name: string | null; driver: string | null }>;
  /** The synthesis voices, or the real code of the media program. An entry can have more fields than the page shows. */
  listVoices(): Promise<{ ok: true; voices: Array<{ name: string; culture: string }> } | { ok: false; code: string }>;
  /** Speaks the fixed test text with `voice` to the playback device `deviceId`. It resolves after both media processes ended. */
  playText(voice: string, deviceId: string): Promise<VoiceUiPlay>;
  /** Called after the route or the local model changed (the voice service checks the SHA-256 of the local model). It never throws. */
  onVoiceChanged?(): void;
  /** True while a call is not `none`. Without it the page cannot refuse a test or a remove during a call. */
  callActive?(): boolean | Promise<boolean>;
  /** Runs the voice precondition check now; the code of a failed check, or null (passed, route off, failed read, service not running). */
  checkReady?(): string | null | Promise<string | null>;
}

type Result<T> = { ok: true; value: T } | { ok: false; code: string; cause?: string };

/** The code of an error from the layer below (a string that looks like a code; never message content). */
function causeOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(code)) return code;
  const message = error instanceof Error ? error.message : null;
  return message && /^[a-z][a-z0-9_]{0,63}$/.test(message) ? message : undefined;
}

const failed = (code: string, error?: unknown): { ok: false; code: string; cause?: string } => {
  const cause = error === undefined ? undefined : causeOf(error);
  return { ok: false, code, ...(cause ? { cause } : {}) };
};

const isOneOf = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === 'string' && (list as readonly string[]).includes(value);
/** A code that the result schema accepts. */
const safeCode = (code: string): string => (CODE_PATTERN.test(code) ? code : 'media_failed');

/** Short names for the audit code (the code allows 39 characters and letters, digits, `_` and `-` only). */
const OPENAI_SHORT = { 'gpt-realtime-2.1-mini': 'mini', 'gpt-realtime-2.1': 'full' } as const;
const LOCAL_SHORT = { small: 'small', medium: 'medium', 'large-v3-turbo': 'turbo' } as const;
const ITEM_SHORT = { program: 'program', 'program-cuda': 'cuda', ...LOCAL_SHORT } as const;
const FAIL_SHORT: Record<string, string> = {
  voice_download_timeout: 'timeout', voice_download_refused: 'refused', voice_download_hash_mismatch: 'hash', voice_extract_failed: 'extract',
};

export interface VoiceUi {
  getVoiceSettings(): Promise<Result<VoiceUiView>>;
  setVoiceSetting(input: { name: string; value: unknown }): Promise<Result<VoiceUiSettings>>;
  saveVoiceKey(input: { key: string }): Promise<Result<{ hasKey: boolean }>>;
  clearVoiceKey(): Promise<Result<{ hasKey: boolean }>>;
  getVoiceDownloads(): Promise<Result<{ downloads: VoiceUiDownload[] }>>;
  startVoiceDownload(input: { item: string }): Promise<Result<{ downloads: VoiceUiDownload[] }>>;
  cancelVoiceDownload(input: { item: string }): Promise<Result<{ downloads: VoiceUiDownload[] }>>;
  removeVoiceDownload(input: { item: string }): Promise<Result<{ downloads: VoiceUiDownload[] }>>;
  playVoiceTest(): Promise<Result<VoiceUiPlay>>;
  listenVoice(): Promise<Result<VoiceUiPlay>>;
  /** Aborts every download that this part started (app quit). */
  stop(): void;
}

export interface VoiceUiContext {
  voice: OfficialLineUiVoiceDeps;
  /** The call settings port: the playback devices and the stored capture device. */
  call: { listDevices(): Promise<Array<{ id: string; name: string; isDefault: boolean }> | null>; getCaptureDevice(): Promise<string | null> };
  /** Writes one audit row for a global change (the Primary Admin account is read by the caller). It never throws. */
  notify(change: SettingChange): Promise<void>;
}

type Device = { id: string; name: string; isDefault: boolean };

export function createVoiceUi(ctx: VoiceUiContext): VoiceUi {
  const { voice, call } = ctx;
  /** The downloads that this process runs, to cancel them. A placeholder holds the item from the start of a request. */
  const running = new Map<VoiceUiItem, AbortController>();
  let testing = false;

  /** The devices of the media program, in the shape of the result schema (an entry that is too long is not listed). null: no list. */
  const allDevices = async (): Promise<Device[] | null> => {
    const all = await call.listDevices();
    if (all === null) return null;
    return all.filter((device) => device.id.length > 0 && device.id.length <= DEVICE_ID_MAX && device.name.length <= DEVICE_NAME_MAX)
      .map((device): Device => ({ id: device.id, name: device.name, isDefault: device.isDefault }));
  };

  /** True when `id` is the capture device. The capture device `default` is the device that the media program flags as the system default. */
  const isCaptureDevice = (id: string, capture: string | null, devices: Device[] | null): boolean =>
    capture !== null && (id === capture || (capture === SYSTEM_DEFAULT_DEVICE && devices !== null && devices.some((device) => device.id === id && device.isDefault)));

  const downloadList = async (): Promise<VoiceUiDownload[]> => {
    const status = await voice.downloads.status((await voice.settings.getVoiceSettings()).localModel);
    return VOICE_ITEMS.map((item): VoiceUiDownload => {
      const state = status[item];
      const failedState = state.status.startsWith('failed:');
      const known = state.status === 'present' || state.status === 'downloading' || state.status === 'checking';
      const code = failedState ? safeCode(state.status.slice('failed:'.length) || 'voice_download_failed') : null;
      return { item, status: failedState ? 'failed' : known ? state.status as 'present' | 'downloading' | 'checking' : 'absent', code,
        receivedBytes: state.receivedBytes, totalBytes: state.totalBytes };
    });
  };
  const downloadsResult = async (): Promise<Result<{ downloads: VoiceUiDownload[] }>> => {
    try { return { ok: true, value: { downloads: await downloadList() } }; } catch (error) { return failed('official_line_ui_read_failed', error); }
  };

  const changed = (): void => { try { voice.onVoiceChanged?.(); } catch { /* the check runs again when a call rings */ } };
  const callIsActive = async (): Promise<boolean> => {
    try { return (await voice.callActive?.()) === true; } catch { return true; }
  };

  const play = async (deviceOf: (settings: VoiceUiSettings) => Promise<string | null | { code: string }>): Promise<Result<VoiceUiPlay>> => {
    if (await callIsActive()) return { ok: true, value: { ok: false, code: 'voice_call_active' } };
    let settings: VoiceUiSettings;
    try { settings = await voice.settings.getVoiceSettings(); } catch (error) { return failed('official_line_ui_read_failed', error); }
    let device: string | null | { code: string };
    try { device = await deviceOf(settings); } catch (error) { return failed('official_line_ui_read_failed', error); }
    if (device === null) return { ok: true, value: { ok: false, code: 'voice_output_device_not_set' } };
    if (typeof device === 'object') return { ok: true, value: { ok: false, code: device.code } };
    if (testing) return { ok: true, value: { ok: false, code: 'voice_test_busy' } };
    testing = true;
    try {
      const played = await voice.playText(settings.ttsVoice, device);
      return { ok: true, value: played.ok ? played : { ok: false, code: safeCode(played.code) } };
    } catch { return { ok: true, value: { ok: false, code: 'media_failed' } }; } finally { testing = false; }
  };

  return {
    async getVoiceSettings() {
      // The readiness check starts first and runs beside the other reads. It has its own limit: not done in 3 s, or failed, gives null.
      let readyTimer: NodeJS.Timeout | undefined;
      const readyPromise: Promise<string | null> = Promise.race([
        Promise.resolve().then(() => voice.checkReady?.() ?? null).catch(() => null),
        new Promise<null>((resolve) => { readyTimer = setTimeout(() => { resolve(null); }, READY_CHECK_LIMIT_MS); }),
      ]).finally(() => { clearTimeout(readyTimer); });
      let settings: VoiceUiSettings;
      let hasKey: boolean;
      let downloads: VoiceUiDownload[];
      try {
        [settings, hasKey, downloads] = await Promise.all([voice.settings.getVoiceSettings(), voice.key.has(), downloadList()]);
      } catch (error) { return failed('official_line_ui_read_failed', error); }
      // A device list or a voice list that the media program does not give is null; the page still shows the other settings.
      const all = await allDevices().catch(() => null);
      const capture = await call.getCaptureDevice().catch(() => null);
      const devices = all === null ? null : all.filter((device) => !isCaptureDevice(device.id, capture, all));
      const outputIsCapture = settings.outputDevice !== null && isCaptureDevice(settings.outputDevice, capture, all);
      const voices = await voice.listVoices().then((listed) => (listed.ok
        ? listed.voices.filter((item) => item.name.length > 0 && item.name.length <= VOICE_NAME_MAX && item.culture.length <= VOICE_CULTURE_MAX)
          .map((item) => ({ name: item.name, culture: item.culture }))
        : null), () => null);
      const gpu = await (voice.gpu?.() ?? Promise.resolve(null)).catch(() => null) ?? { nvidia: false, driverOk: false, name: null, driver: null };
      const notReady = await readyPromise;
      return { ok: true, value: { ...settings, hasKey, downloads, devices, outputIsCapture, voices, gpu, notReady: notReady !== null && CODE_PATTERN.test(notReady) ? notReady : null } };
    },

    async setVoiceSetting(input) {
      const { name, value } = input;
      let current: VoiceUiSettings;
      try { current = await voice.settings.getVoiceSettings(); } catch (error) { return failed('official_line_ui_read_failed', error); }
      const write = async (written: Partial<VoiceUiSettings>, change: SettingChange | null): Promise<Result<VoiceUiSettings>> => {
        try { await voice.settings.setVoiceSetting(name as VoiceUiSettingName, (written as Record<string, string | number>)[name] as string | number); } catch (error) { return failed('official_line_ui_write_failed', error); }
        if (change) await ctx.notify(change);
        // The change is written: the result is the written value (no read after the write).
        return { ok: true, value: { ...current, ...written } };
      };
      if (name === 'route') {
        if (!isOneOf(VOICE_ROUTES, value)) return failed('official_line_ui_invalid_input');
        if (value === current.route) return { ok: true, value: current };
        const done = await write({ route: value }, { kind: 'voice_route', from: current.route, to: value });
        if (done.ok) changed();
        return done;
      }
      if (name === 'answerDelayMs') {
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > VOICE_ANSWER_DELAY_MAX_MS) return failed('official_line_ui_invalid_input');
        if (value === current.answerDelayMs) return { ok: true, value: current };
        return write({ answerDelayMs: value }, { kind: 'voice_answer_delay' });
      }
      if (name === 'outputDevice') {
        if (typeof value !== 'string' || value.length === 0) return failed('official_line_ui_invalid_input');
        let all: Device[] | null;
        let capture: string | null;
        try { all = await allDevices(); capture = await call.getCaptureDevice(); } catch (error) { return failed('official_line_ui_read_failed', error); }
        // The output device is never the capture device. The page shows a separate text for this code.
        if (isCaptureDevice(value, capture, all)) return failed('official_line_ui_voice_output_is_capture');
        if (all === null) return { ok: false, code: 'official_line_ui_read_failed', cause: 'media_unavailable' };
        if (!all.some((device) => device.id === value)) return failed('official_line_ui_invalid_input');
        if (value === current.outputDevice) return { ok: true, value: current };
        return write({ outputDevice: value }, { kind: 'voice_output_device' });
      }
      if (name === 'openaiModel') {
        if (!isOneOf(VOICE_OPENAI_MODELS, value)) return failed('official_line_ui_invalid_input');
        if (value === current.openaiModel) return { ok: true, value: current };
        return write({ openaiModel: value }, { kind: 'voice_openai_model', from: OPENAI_SHORT[current.openaiModel], to: OPENAI_SHORT[value] });
      }
      if (name === 'localModel') {
        if (!isOneOf(VOICE_LOCAL_MODELS, value)) return failed('official_line_ui_invalid_input');
        if (value === current.localModel) return { ok: true, value: current };
        const done = await write({ localModel: value }, { kind: 'voice_local_model', from: LOCAL_SHORT[current.localModel], to: LOCAL_SHORT[value] });
        if (done.ok) changed();
        return done;
      }
      if (name === 'whisperBackend') {
        if (!isOneOf(VOICE_WHISPER_BACKENDS, value)) return failed('official_line_ui_invalid_input');
        if (value === current.whisperBackend) return { ok: true, value: current };
        return write({ whisperBackend: value }, { kind: 'voice_whisper_backend', from: current.whisperBackend, to: value });
      }
      if (name === 'callAgentModel') {
        if (!isOneOf(VOICE_CALL_AGENT_MODELS, value)) return failed('official_line_ui_invalid_input');
        if (value === current.callAgentModel) return { ok: true, value: current };
        return write({ callAgentModel: value }, { kind: 'voice_call_model', from: current.callAgentModel, to: value });
      }
      if (name === 'ttsVoice') {
        if (typeof value !== 'string' || value.length === 0) return failed('official_line_ui_invalid_input');
        if (value !== 'default') {
          const listed = await voice.listVoices().catch(() => null);
          if (listed === null || !listed.ok) return { ok: false, code: 'official_line_ui_read_failed', cause: listed && !listed.ok ? listed.code : 'media_unavailable' };
          if (!listed.voices.some((item) => item.name === value)) return failed('official_line_ui_invalid_input');
        }
        if (value === current.ttsVoice) return { ok: true, value: current };
        return write({ ttsVoice: value }, { kind: 'voice_tts_voice' });
      }
      return failed('official_line_ui_invalid_input');
    },

    async saveVoiceKey(input) {
      if (typeof input.key !== 'string') return failed('official_line_ui_invalid_input');
      // The key is trimmed before the check and the save (a paste can carry a space or a line break at the end).
      const key = input.key.trim();
      let saved: boolean;
      // Only the code of the layer below is kept from an error; the key is never read back.
      try { saved = await voice.key.save(key); } catch (error) { return failed('official_line_ui_write_failed', error); }
      if (!saved) return failed('official_line_ui_invalid_input');
      await ctx.notify({ kind: 'voice_key', to: 'saved' });
      return { ok: true, value: { hasKey: true } };
    },

    async clearVoiceKey() {
      try { await voice.key.remove(); } catch (error) { return failed('official_line_ui_write_failed', error); }
      await ctx.notify({ kind: 'voice_key', to: 'cleared' });
      return { ok: true, value: { hasKey: await voice.key.has().catch(() => false) } };
    },

    getVoiceDownloads: downloadsResult,

    async startVoiceDownload(input) {
      const item = input.item;
      if (!isOneOf(VOICE_ITEMS, item)) return failed('official_line_ui_invalid_input');
      // The placeholder is set before the first await: a second start is a no-op and a cancel aborts the job that this start runs.
      if (running.has(item)) return downloadsResult();
      const controller = new AbortController();
      running.set(item, controller);
      let before;
      try { before = (await voice.downloads.status())[item]; } catch (error) { running.delete(item); return failed('official_line_ui_read_failed', error); }
      // An item that is present, checked now or held by a download is not started again.
      if (before.status === 'present' || before.status === 'downloading' || before.status === 'checking') {
        running.delete(item);
        return downloadsResult();
      }
      await ctx.notify({ kind: 'voice_download', item: ITEM_SHORT[item], event: 'started' });
      let job: Promise<void>;
      try { job = voice.downloads.download(item, controller.signal); } catch (error) { job = Promise.reject(error); }
      void job.then(
        () => ctx.notify({ kind: 'voice_download', item: ITEM_SHORT[item], event: 'done' }),
        (error: unknown) => {
          const code = causeOf(error) ?? 'voice_download_failed';
          return ctx.notify({ kind: 'voice_download', item: ITEM_SHORT[item],
            event: code === 'voice_download_cancelled' ? 'cancelled' : { fail: FAIL_SHORT[code] ?? 'other' } });
        },
      ).finally(() => { if (running.get(item) === controller) running.delete(item); });
      return downloadsResult();
    },

    async cancelVoiceDownload(input) {
      if (!isOneOf(VOICE_ITEMS, input.item)) return failed('official_line_ui_invalid_input');
      running.get(input.item)?.abort();
      return downloadsResult();
    },

    async removeVoiceDownload(input) {
      const item = input.item;
      if (!isOneOf(VOICE_ITEMS, item)) return failed('official_line_ui_invalid_input');
      if (running.has(item)) return failed('voice_download_busy');
      if (await callIsActive()) return failed('voice_call_active');
      try { await voice.downloads.remove(item); } catch (error) {
        return causeOf(error) === 'voice_download_busy' ? failed('voice_download_busy') : failed('official_line_ui_write_failed', error);
      }
      await ctx.notify({ kind: 'voice_download', item: ITEM_SHORT[item], event: 'removed' });
      return downloadsResult();
    },

    playVoiceTest: () => play(async (settings) => {
      if (settings.outputDevice === null) return null;
      // The output device is never the capture device (the capture device can be changed after the output device was saved).
      // The check does not need the device list: the stored ids are compared even when the media program gives no list.
      const capture = await call.getCaptureDevice();
      const all = await allDevices().catch(() => null);
      if (isCaptureDevice(settings.outputDevice, capture, all)) return { code: 'voice_output_same_as_capture' };
      if (all !== null && !all.some((device) => device.id === settings.outputDevice)) return { code: 'voice_output_device_invalid' };
      return settings.outputDevice;
    }),

    listenVoice: () => play(async () => SYSTEM_DEFAULT_DEVICE),

    stop() {
      for (const controller of running.values()) controller.abort();
    },
  };
}
