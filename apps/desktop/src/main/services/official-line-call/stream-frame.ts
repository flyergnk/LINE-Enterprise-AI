// F9〈通話串流接口〉的純函式：binary frame 編碼、hello 檢查、控制訊息（LineBridge 新寫）。
import { z } from 'zod';

export const FRAME_KIND = Object.freeze({ audio: 0x01, video: 0x02 });
export const AUDIO_SAMPLE_RATES = [16000, 24000] as const;
export type AudioSampleRate = typeof AUDIO_SAMPLE_RATES[number];
export const DEFAULT_SAMPLE_RATE: AudioSampleRate = 16000;
export const DEFAULT_VIDEO_FPS = 5;
export const MAX_JPEG_BYTES = 1024 * 1024;
/** 20 ms 單聲道 PCM16LE 的位元組數。 */
export function audioFrameBytes(sampleRate: AudioSampleRate): number {
  return (sampleRate / 50) * 2;
}

const HelloSchema = z.object({
  type: z.literal('hello'),
  token: z.string().min(16).max(256),
  audio: z.object({ sampleRate: z.union([z.literal(16000), z.literal(24000)]).default(DEFAULT_SAMPLE_RATE) }).strict().optional(),
  video: z.object({ fps: z.number().int().min(1).max(15).default(DEFAULT_VIDEO_FPS) }).strict().optional(),
}).strict();

export interface StreamHello {
  token: string;
  sampleRate: AudioSampleRate;
  /** null：不收影像。 */
  videoFps: number | null;
}

/** 第一個 text frame → hello；格式不對回 null。 */
export function parseHello(text: string): StreamHello | null {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return null; }
  const parsed = HelloSchema.safeParse(value);
  if (!parsed.success) return null;
  return {
    token: parsed.data.token,
    sampleRate: parsed.data.audio?.sampleRate ?? DEFAULT_SAMPLE_RATE,
    videoFps: parsed.data.video ? parsed.data.video.fps : null,
  };
}

/** 聲音 frame：一段 20 ms 的 PCM；長度不對回 null。 */
export function encodeAudioFrame(pcm: Uint8Array, sampleRate: AudioSampleRate): Buffer | null {
  if (pcm.byteLength !== audioFrameBytes(sampleRate)) return null;
  return Buffer.concat([Buffer.from([FRAME_KIND.audio]), pcm]);
}

/** 影像 frame：一張 JPEG（開頭 FF D8）；超過上限或不是 JPEG 回 null。 */
export function encodeVideoFrame(jpeg: Uint8Array): Buffer | null {
  if (jpeg.byteLength < 2 || jpeg.byteLength > MAX_JPEG_BYTES || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return null;
  return Buffer.concat([Buffer.from([FRAME_KIND.video]), jpeg]);
}

/**
 * Uplink frame of an Agent account call (client to server): byte 0x01, then PCM16LE mono at the sample rate of the hello.
 * The length must be a whole number of samples and at most 1 s of audio. Any other frame gives null.
 */
export function parseUplinkFrame(frame: Uint8Array, sampleRate: AudioSampleRate): Uint8Array | null {
  if (frame.byteLength < 3 || frame[0] !== FRAME_KIND.audio) return null;
  const pcm = frame.subarray(1);
  if (pcm.byteLength % 2 !== 0 || pcm.byteLength > sampleRate * 2) return null;
  return pcm;
}

export type StreamControl =
  | { type: 'ready'; audio: { sampleRate: AudioSampleRate }; video: { fps: number } | null }
  | { type: 'camera'; state: 'on' | 'off' }
  | { type: 'speaking'; names: string[] }
  | { type: 'end' };

export function encodeControl(message: StreamControl): string {
  return JSON.stringify(message);
}
