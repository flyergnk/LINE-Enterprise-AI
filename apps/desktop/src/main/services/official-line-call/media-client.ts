// F9〈媒體裝置〉：和 LineMedia.exe 之間收聲音與影像（LineBridge 新寫）。
// - devices／level：一次性指令，stdout 一行 JSON。
// - stream：常駐子程序，stdout 是「種類 1 byte＋長度 4 byte LE＋資料」的 frame；關閉 stdin 結束。
// 聲音、影像只經過記憶體，不存檔、不寫 log。子程序不經 shell 啟動。
// Target change: before each spawn, the client verifies the resource folder (resources.ts). The folder comes from the configuration.
import { spawn, type ChildProcess } from 'node:child_process';
import { verifyCallMediaResources } from './resources.js';

export interface AudioDevice {
  id: string;
  name: string;
  isDefault: boolean;
}

export type MediaFrame =
  | { kind: 'audio'; sampleRate: number; pcm: Buffer }
  | { kind: 'video'; jpeg: Buffer }
  | { kind: 'error'; code: string };

const KIND_AUDIO = 0x01;
const KIND_VIDEO = 0x02;
const KIND_ERROR = 0x7f;
const HEADER_BYTES = 5;
/** 一個 frame 的上限（192 kHz 單聲道的一個封包、1 MB JPEG 都遠低於此）。超過就當成資料損壞。 */
export const MAX_MEDIA_FRAME_BYTES = 4 * 1024 * 1024;
const ERROR_CODE = /^[a-z0-9_]{1,64}$/;

/** 純函式：從累積的 stdout 切出完整的 frame；剩下不完整的部分留到下次。資料損壞時 invalid 為 true。 */
export function parseMediaFrames(buffer: Buffer): { frames: MediaFrame[]; rest: Buffer; invalid: boolean } {
  const frames: MediaFrame[] = [];
  let offset = 0;
  while (buffer.length - offset >= HEADER_BYTES) {
    const kind = buffer[offset];
    const length = buffer.readUInt32LE(offset + 1);
    if (length > MAX_MEDIA_FRAME_BYTES) return { frames, rest: Buffer.alloc(0), invalid: true };
    if (buffer.length - offset - HEADER_BYTES < length) break;
    const payload = buffer.subarray(offset + HEADER_BYTES, offset + HEADER_BYTES + length);
    offset += HEADER_BYTES + length;
    if (kind === KIND_AUDIO) {
      if (length < 4 || (length - 4) % 2 !== 0) return { frames, rest: Buffer.alloc(0), invalid: true };
      frames.push({ kind: 'audio', sampleRate: payload.readUInt32LE(0), pcm: Buffer.from(payload.subarray(4)) });
    } else if (kind === KIND_VIDEO) {
      frames.push({ kind: 'video', jpeg: Buffer.from(payload) });
    } else if (kind === KIND_ERROR) {
      const code = payload.toString('utf8');
      frames.push({ kind: 'error', code: ERROR_CODE.test(code) ? code : 'media_failed' });
    } else {
      return { frames, rest: Buffer.alloc(0), invalid: true };
    }
  }
  return { frames, rest: Buffer.from(buffer.subarray(offset)), invalid: false };
}

/** 純函式：devices 指令的輸出 → 裝置清單；格式不對回 null。 */
export function parseDeviceList(text: string): AudioDevice[] | null {
  const body = parseLine(text);
  if (!body || body.ok !== true || !Array.isArray(body.devices)) return null;
  const devices: AudioDevice[] = [];
  for (const item of body.devices as unknown[]) {
    if (!item || typeof item !== 'object') return null;
    const { id, name, isDefault } = item as Record<string, unknown>;
    if (typeof id !== 'string' || id === '' || typeof name !== 'string' || typeof isDefault !== 'boolean') return null;
    devices.push({ id, name, isDefault });
  }
  return devices;
}

/** 純函式：level 指令的輸出 → 峰值（0～1）或錯誤代碼。 */
export function parseLevel(text: string): { ok: true; peak: number } | { ok: false; code: string } {
  const body = parseLine(text);
  if (!body) return { ok: false, code: 'media_failed' };
  if (body.ok === true && typeof body.peak === 'number' && body.peak >= 0 && body.peak <= 1) return { ok: true, peak: body.peak };
  return { ok: false, code: typeof body.code === 'string' && ERROR_CODE.test(body.code) ? body.code : 'media_failed' };
}

// ---- Playback and speech (call voice service) ----
// Frame format of `play` stdin and `tts` stdout: kind (1 byte) + length (4 bytes LE) + payload.
// 0x01 audio: PCM16LE mono (no rate prefix; the rate is a command argument). 0x03 flush. 0x04 end. 0x05 utterance end. 0x7F error.
const KIND_PLAY_FLUSH = 0x03;
const KIND_PLAY_END = 0x04;
const KIND_UTTERANCE_END = 0x05;
/** Max payload of one audio frame that this client sends (the helper accepts up to MAX_MEDIA_FRAME_BYTES). */
const MAX_PLAY_PAYLOAD_BYTES = 64 * 1024;
const MAX_NAME_CHARS = 512;
/** Limit of queued playback audio: input ms written minus ms reported as played. */
const MAX_QUEUED_MS = 120_000;
const MAX_EVENT_LINE_CHARS = 64 * 1024;
const PLAY_SAMPLE_RATES: readonly number[] = [16000, 24000, 48000];
// C0 and C1 control characters, line separator U+2028 and paragraph separator U+2029.
const CONTROL_CLASS = '[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]';
const CONTROL_CHARS = new RegExp(CONTROL_CLASS);
const CONTROL_RUNS = new RegExp(`${CONTROL_CLASS}+`, 'g');

export interface Voice {
  name: string;
  culture: string;
  gender: string;
}

export type SpeechFrame =
  | { kind: 'audio'; pcm: Buffer }
  | { kind: 'utteranceEnd' }
  | { kind: 'error'; code: string };

export type PlaybackEvent =
  | { type: 'ready'; format: { rate: number; channels: number; bits: number; float: boolean; inputRate: number } }
  | { type: 'played'; ms: number }
  | { type: 'idle' }
  | { type: 'error'; code: string };

/** Pure function: encode one frame for `play` stdin. */
export function encodePlayFrame(kind: number, payload: Buffer = Buffer.alloc(0)): Buffer {
  const header = Buffer.alloc(HEADER_BYTES);
  header[0] = kind;
  header.writeUInt32LE(payload.length, 1);
  return payload.length === 0 ? header : Buffer.concat([header, payload]);
}

/** Pure function: cut complete `tts` stdout frames from the accumulated output. The rest waits for the next call. */
export function parseSpeechFrames(buffer: Buffer): { frames: SpeechFrame[]; rest: Buffer; invalid: boolean } {
  const frames: SpeechFrame[] = [];
  let offset = 0;
  while (buffer.length - offset >= HEADER_BYTES) {
    const kind = buffer[offset];
    const length = buffer.readUInt32LE(offset + 1);
    if (length > MAX_MEDIA_FRAME_BYTES) return { frames, rest: Buffer.alloc(0), invalid: true };
    if (buffer.length - offset - HEADER_BYTES < length) break;
    const payload = buffer.subarray(offset + HEADER_BYTES, offset + HEADER_BYTES + length);
    offset += HEADER_BYTES + length;
    if (kind === KIND_AUDIO) {
      if (length % 2 !== 0) return { frames, rest: Buffer.alloc(0), invalid: true };
      frames.push({ kind: 'audio', pcm: Buffer.from(payload) });
    } else if (kind === KIND_UTTERANCE_END) {
      frames.push({ kind: 'utteranceEnd' });
    } else if (kind === KIND_ERROR) {
      const code = payload.toString('utf8');
      frames.push({ kind: 'error', code: ERROR_CODE.test(code) ? code : 'media_failed' });
    } else {
      return { frames, rest: Buffer.alloc(0), invalid: true };
    }
  }
  return { frames, rest: Buffer.from(buffer.subarray(offset)), invalid: false };
}

/** Pure function: one stdout line of `play` → event; null when the line is not a valid event. */
export function parsePlaybackEvent(line: string): PlaybackEvent | null {
  const body = parseLine(line);
  if (!body) return null;
  if (body.type === 'idle') return { type: 'idle' };
  if (body.type === 'played') {
    return typeof body.ms === 'number' && Number.isFinite(body.ms) && body.ms >= 0 ? { type: 'played', ms: body.ms } : null;
  }
  if (body.type === 'error') {
    return { type: 'error', code: typeof body.code === 'string' && ERROR_CODE.test(body.code) ? body.code : 'media_failed' };
  }
  if (body.type === 'ready') {
    const f = body.format as Record<string, unknown> | null | undefined;
    if (!f || typeof f !== 'object') return null;
    const { rate, channels, bits, inputRate } = f;
    if (typeof rate !== 'number' || typeof channels !== 'number' || typeof bits !== 'number' || typeof inputRate !== 'number' || typeof f.float !== 'boolean') return null;
    return { type: 'ready', format: { rate, channels, bits, float: f.float, inputRate } };
  }
  return null;
}

/** Pure function: `voices` output → voice list, or the real error code when the output is not a voice list. */
export function parseVoiceList(text: string): { ok: true; voices: Voice[] } | { ok: false; code: string } {
  const body = parseLine(text);
  if (!body) return { ok: false, code: 'media_failed' };
  if (body.ok !== true || !Array.isArray(body.voices)) {
    return { ok: false, code: typeof body.code === 'string' && ERROR_CODE.test(body.code) ? body.code : 'media_failed' };
  }
  const voices: Voice[] = [];
  for (const item of body.voices as unknown[]) {
    if (!item || typeof item !== 'object') return { ok: false, code: 'media_failed' };
    const { name, culture, gender } = item as Record<string, unknown>;
    if (typeof name !== 'string' || name === '' || typeof culture !== 'string' || typeof gender !== 'string') return { ok: false, code: 'media_failed' };
    voices.push({ name, culture, gender });
  }
  return { ok: true, voices };
}

/** A device id or voice name: 1 to 512 characters, no control characters. */
export function isValidMediaName(value: string): boolean {
  return value.length >= 1 && value.length <= MAX_NAME_CHARS && !CONTROL_CHARS.test(value);
}

/** Pure function: one text line for `tts` stdin. Line breaks and control characters become spaces. Empty result: ''. */
export function normalizeSpeechText(text: string): string {
  return text.replace(CONTROL_RUNS, ' ').replace(/ {2,}/g, ' ').trim();
}

function parseLine(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text.trim());
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

export interface MediaStreamOptions {
  /** 裝置 A 的 id；null 不錄音。 */
  deviceId: string | null;
  /** 影像張數／秒；0 不擷取影像。 */
  fps: number;
  processName: string;
  windowClasses: readonly string[];
  onFrame(frame: MediaFrame): void;
}

export interface MediaStream {
  stop(): void;
}

export interface PlaybackHandlers {
  /** The helper opened the device. */
  onReady?(format: { rate: number; channels: number; bits: number; float: boolean; inputRate: number }): void;
  /** Total ms of input audio played since the start. */
  onPlayed?(ms: number): void;
  /** The queue and the device buffer are empty. */
  onIdle?(): void;
  /** A real error code (media_device_unavailable, media_failed, media_frame_invalid, media_unavailable, media_client_resource_invalid). */
  onError?(code: string): void;
  /** The process ended. code is null when it never started or a signal ended it. */
  onExit?(code: number | null): void;
}

export interface PlaybackSession {
  /** PCM16LE mono at the session sample rate. An odd last byte waits for the next write. */
  write(pcm: Buffer): void;
  /** Drop all audio that is queued and not yet played. */
  flush(): void;
  /** Play what is queued, then the process exits. */
  end(): void;
  /** Close stdin and stop the process. */
  close(): void;
}

export interface SpeechHandlers {
  /** PCM16LE mono at the session sample rate. */
  onAudio?(pcm: Buffer): void;
  /** One call per speak() that had text. */
  onUtteranceEnd?(): void;
  onError?(code: string): void;
  onExit?(code: number | null): void;
}

export interface SpeechSession {
  /** Line breaks and control characters in the text become spaces. Empty text is ignored. */
  speak(text: string): void;
  close(): void;
}

export interface MediaClient {
  listDevices(): Promise<AudioDevice[] | null>;
  level(deviceId: string, ms: number): Promise<{ ok: true; peak: number } | { ok: false; code: string }>;
  startStream(options: MediaStreamOptions): MediaStream;
  /** deviceId: an id from listDevices, or 'default'. sampleRate: 16000, 24000 or 48000. */
  startPlayback(deviceId: string, sampleRate: number, handlers?: PlaybackHandlers): PlaybackSession;
  /** The voice list, or null with the real error code kept in the result of listVoicesResult. */
  listVoices(): Promise<Voice[] | null>;
  listVoicesResult(): Promise<{ ok: true; voices: Voice[] } | { ok: false; code: string }>;
  /** voice: a voice name from listVoices, or 'default'. */
  startSpeech(voice: string, sampleRate: number, handlers?: SpeechHandlers): SpeechSession;
}

/** The `dist/line-media/v1` folder (in a packaged app: `resources\app.asar.unpacked\dist\line-media\v1`). It is verified before each spawn. */
export interface MediaClientConfig {
  resourceRoot: string;
}

const ONE_SHOT_TIMEOUT_MS = 15_000;
/** Code of a failed resource verification. A one-shot command returns it in a level result; a stream sends it as an error frame. */
const RESOURCE_INVALID = 'media_client_resource_invalid';

export function createMediaClient(config: MediaClientConfig): MediaClient {
  /** The stdout of the command. null: the resource verification failed and nothing started. */
  const runOnce = async (args: string[]): Promise<string | null> => {
    const resources = await verifyCallMediaResources(config.resourceRoot).catch(() => null);
    if (resources === null) return null;
    return new Promise<string>((resolve) => {
      let child: ChildProcess;
      try {
        child = spawn(resources.exePath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      } catch {
        resolve('');
        return;
      }
      let out = '';
      const timer = setTimeout(() => child.kill(), ONE_SHOT_TIMEOUT_MS);
      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => { if (out.length < 1024 * 1024) out += chunk; });
      child.on('error', () => { clearTimeout(timer); resolve(''); });
      child.on('close', () => { clearTimeout(timer); resolve(out); });
    });
  };
  /**
   * A long-running child with piped stdin and stdout. The resource check runs before the spawn.
   * Data sent before the spawn waits in memory. A close before the check ends prevents the spawn.
   */
  const launch = (args: string[], hooks: { onStdout(chunk: Buffer): void; onFail(code: string): void; onExit(code: number | null): void }): { send(data: Buffer): void; close(): void } => {
    let child: ChildProcess | null = null;
    let closed = false;
    let exited = false;
    /** Data not yet written to stdin: it waits for the spawn, or for the 'drain' event after a write returned false. */
    const waiting: Buffer[] = [];
    let blocked = false;
    const pump = (): void => {
      blocked = false;
      const stdin = child?.stdin;
      if (!stdin || closed) return;
      while (waiting.length > 0) {
        if (!stdin.write(waiting.shift() as Buffer)) { blocked = true; return; }
      }
    };
    const finish = (code: number | null): void => {
      if (exited) return;
      exited = true;
      closed = true;
      hooks.onExit(code);
    };
    const close = (): void => {
      if (closed) return;
      closed = true;
      const current = child;
      // No child yet: report the exit in a microtask, never inside close().
      if (!current) { queueMicrotask(() => finish(null)); return; }
      current.stdin?.end();
      setTimeout(() => { if (current.exitCode === null && current.signalCode === null) current.kill(); }, 2_000).unref();
    };
    void verifyCallMediaResources(config.resourceRoot).then((resources) => {
      if (closed) return;
      try {
        const spawned = spawn(resources.exePath, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], shell: false });
        child = spawned;
        spawned.stdin?.on('error', () => undefined);
        spawned.on('error', () => { if (!exited) hooks.onFail('media_unavailable'); finish(null); });
        spawned.on('close', (code) => finish(code));
        spawned.stdout?.on('data', (chunk: Buffer) => { if (!exited) hooks.onStdout(chunk); });
        spawned.stdin?.on('drain', pump);
        pump();
      } catch {
        hooks.onFail('media_unavailable');
        finish(null);
      }
    }, () => {
      if (closed) return;
      hooks.onFail(RESOURCE_INVALID);
      finish(null);
    });
    return {
      send: (data) => {
        if (closed) return;
        waiting.push(data);
        if (child && !blocked) pump();
      },
      close,
    };
  };
  /** A session that refuses the input: it reports the code and exits at once. */
  const rejected = (code: string, onError?: (code: string) => void, onExit?: (code: number | null) => void): { send(): void; close(): void } => {
    queueMicrotask(() => { onError?.(code); onExit?.(null); });
    return { send: () => undefined, close: () => undefined };
  };
  return {
    startPlayback: (deviceId, sampleRate, handlers = {}) => {
      if (!isValidMediaName(deviceId)) return { ...rejected('media_device_unavailable', handlers.onError, handlers.onExit), write: () => undefined, flush: () => undefined, end: () => undefined };
      if (!PLAY_SAMPLE_RATES.includes(sampleRate)) return { ...rejected('media_failed', handlers.onError, handlers.onExit), write: () => undefined, flush: () => undefined, end: () => undefined };
      let text = '';
      let carry: Buffer | null = null;
      let writtenMs = 0;
      let playedMs = 0;
      const session = launch(['play', deviceId, String(sampleRate)], {
        onStdout: (chunk) => {
          text += chunk.toString('utf8');
          let newline = text.indexOf('\n');
          while (newline >= 0) {
            const event = parsePlaybackEvent(text.slice(0, newline));
            text = text.slice(newline + 1);
            if (event?.type === 'ready') handlers.onReady?.(event.format);
            else if (event?.type === 'played') {
              playedMs = event.ms;
              if (playedMs > writtenMs) writtenMs = playedMs;
              handlers.onPlayed?.(event.ms);
            }
            else if (event?.type === 'idle') handlers.onIdle?.();
            else if (event?.type === 'error') handlers.onError?.(event.code);
            newline = text.indexOf('\n');
          }
          if (text.length > MAX_EVENT_LINE_CHARS) { text = ''; handlers.onError?.('media_frame_invalid'); session.close(); }
        },
        onFail: (code) => handlers.onError?.(code),
        onExit: (code) => handlers.onExit?.(code),
      });
      return {
        write: (pcm) => {
          let data = carry === null ? pcm : Buffer.concat([carry, pcm]);
          const previousCarry = carry;
          carry = null;
          const whole = data.length - (data.length % 2);
          // Backpressure: input ms written minus ms reported as played. A write over the limit is refused as a whole.
          const addedMs = (whole / 2) * 1000 / sampleRate;
          if (writtenMs - playedMs + addedMs > MAX_QUEUED_MS) {
            carry = previousCarry;
            handlers.onError?.('media_queue_full');
            return;
          }
          writtenMs += addedMs;
          if (whole !== data.length) { carry = Buffer.from(data.subarray(whole)); data = data.subarray(0, whole); }
          for (let offset = 0; offset < data.length; offset += MAX_PLAY_PAYLOAD_BYTES) {
            session.send(encodePlayFrame(KIND_AUDIO, data.subarray(offset, Math.min(data.length, offset + MAX_PLAY_PAYLOAD_BYTES))));
          }
        },
        flush: () => {
          carry = null;
          // The helper drops the queued audio: the outstanding input is only what the device already holds.
          writtenMs = playedMs;
          session.send(encodePlayFrame(KIND_PLAY_FLUSH));
        },
        end: () => session.send(encodePlayFrame(KIND_PLAY_END)),
        close: () => session.close(),
      };
    },
    listVoices: async () => {
      const out = await runOnce(['voices']);
      if (out === null) return null;
      const result = parseVoiceList(out);
      return result.ok ? result.voices : null;
    },
    listVoicesResult: async () => {
      const out = await runOnce(['voices']);
      return out === null ? { ok: false, code: RESOURCE_INVALID } : parseVoiceList(out);
    },
    startSpeech: (voice, sampleRate, handlers = {}) => {
      if (!isValidMediaName(voice)) return { ...rejected('media_voice_unavailable', handlers.onError, handlers.onExit), speak: () => undefined };
      if (!PLAY_SAMPLE_RATES.includes(sampleRate)) return { ...rejected('media_failed', handlers.onError, handlers.onExit), speak: () => undefined };
      let pending: Buffer = Buffer.alloc(0);
      const session = launch(['tts', voice, String(sampleRate)], {
        onStdout: (chunk) => {
          const parsed = parseSpeechFrames(pending.length === 0 ? chunk : Buffer.concat([pending, chunk]));
          pending = parsed.rest;
          for (const frame of parsed.frames) {
            if (frame.kind === 'audio') handlers.onAudio?.(frame.pcm);
            else if (frame.kind === 'utteranceEnd') handlers.onUtteranceEnd?.();
            else handlers.onError?.(frame.code);
          }
          if (parsed.invalid) { handlers.onError?.('media_frame_invalid'); session.close(); }
        },
        onFail: (code) => handlers.onError?.(code),
        onExit: (code) => handlers.onExit?.(code),
      });
      return {
        speak: (text) => {
          const line = normalizeSpeechText(text);
          if (line !== '') session.send(Buffer.from(`${line}\n`, 'utf8'));
        },
        close: () => session.close(),
      };
    },
    listDevices: async () => {
      const out = await runOnce(['devices']);
      return out === null ? null : parseDeviceList(out);
    },
    level: async (deviceId, ms) => {
      const out = await runOnce(['level', deviceId, String(ms)]);
      return out === null ? { ok: false, code: RESOURCE_INVALID } : parseLevel(out);
    },
    startStream: (options) => {
      let child: ChildProcess | null = null;
      let pending: Buffer = Buffer.alloc(0);
      let stopped = false;
      const stop = (): void => {
        if (stopped) return;
        stopped = true;
        const current = child;
        if (!current) return;
        current.stdin?.end();
        setTimeout(() => { if (current.exitCode === null) current.kill(); }, 2_000).unref();
      };
      // The verification is asynchronous: a stop before it ends prevents the spawn.
      // Any rejection of the verification gives RESOURCE_INVALID. A failure of the spawn itself gives media_unavailable.
      void verifyCallMediaResources(config.resourceRoot).then((resources) => {
        if (stopped) return;
        try {
          const spawned = spawn(resources.exePath, ['stream', options.deviceId ?? '-', String(options.fps), options.processName, options.windowClasses.join(',')],
            { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
          child = spawned;
          spawned.stdin?.on('error', () => undefined);
          spawned.on('error', () => { if (!stopped) options.onFrame({ kind: 'error', code: 'media_unavailable' }); stopped = true; });
          spawned.stdout?.on('data', (chunk: Buffer) => {
            if (stopped) return;
            const parsed = parseMediaFrames(pending.length === 0 ? chunk : Buffer.concat([pending, chunk]));
            pending = parsed.rest;
            for (const frame of parsed.frames) options.onFrame(frame);
            if (parsed.invalid) { options.onFrame({ kind: 'error', code: 'media_frame_invalid' }); stop(); }
          });
        } catch {
          if (!stopped) options.onFrame({ kind: 'error', code: 'media_unavailable' });
          stopped = true;
        }
      }, () => {
        if (stopped) return;
        stopped = true;
        options.onFrame({ kind: 'error', code: RESOURCE_INVALID });
      });
      return { stop };
    },
  };
}
