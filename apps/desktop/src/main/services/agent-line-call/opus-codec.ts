// Opus codec of the Agent account call (docs/architecture/agent-line-call.md): 48 kHz, mono, 20 ms frames, as the linejs call session uses it.
// The codec is the linejs `opusCodecFactory()` (opusscript, WebAssembly). Main is one esbuild bundle without node_modules, and the
// opusscript loader reads its `.wasm` file next to its own script. So Main does not import `@evex/linejs/call` or `opusscript` by a static
// import: it loads them at run time from the staged worker folder (`resources/line-worker/node_modules` in a packaged app, the repository
// `node_modules` in development), where `opusscript/build/opusscript_native_wasm.wasm` sits next to its loader.
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

export const OPUS_SAMPLE_RATE = 48_000;
/** Samples of one 20 ms frame at 48 kHz mono. */
export const OPUS_FRAME_SAMPLES = 960;
/** Bytes of one 20 ms frame of PCM16LE at 48 kHz mono. */
export const OPUS_FRAME_BYTES = OPUS_FRAME_SAMPLES * 2;

interface PcmFrameLike { samples: Int16Array; sampleRate: number; channels: number }
interface EncoderLike { encode(frame: PcmFrameLike): Uint8Array | null; close?(): void }
interface DecoderLike { decode(packet: Uint8Array): PcmFrameLike | null; close?(): void }
export interface CodecFactoryLike {
  newEncoder(options: { sampleRate: number; channels: number }): EncoderLike;
  newDecoder(options: { sampleRate: number; channels: number }): DecoderLike;
}

/**
 * The PLANET 1:1 audio payload is one prefix byte, then one standard Opus packet. Source: linejs `client/features/call/audio.ts`, the doc of
 * `NativeGroupOpusPacketizeOptions.inputPrefixBytes`: "PLANET 1:1 examples usually pass packets shaped as `00 + opus`".
 * The Agent account call (1:1 only) adds this byte to each Opus packet that it sends.
 */
export const PLANET_SEND_PREFIX = 0x00;
/**
 * linejs names two prefix values (`nativePrefix` of `packetizeNativeGroupOpusPairs`: 0x00 and 0x10). A real call also gave other values.
 * The receive side removes exactly one prefix byte from every payload, whatever its value; these two values are only counted by name.
 */
export const PLANET_NAMED_PREFIXES: readonly number[] = [0x00, 0x10];

/** One Opus packet to the payload that the worker gives to the transport: the prefix byte, then the packet. */
export function withPlanetPrefix(opus: Uint8Array): Uint8Array {
  const payload = new Uint8Array(opus.byteLength + 1);
  payload[0] = PLANET_SEND_PREFIX;
  payload.set(opus, 1);
  return payload;
}

/**
 * A received payload to its Opus packet. A payload of at least 2 bytes loses its first byte, whatever its value.
 * `prefix` names the removed byte: `p00`, `p10` or `other` (any other value). A payload of 1 byte or less is `short`: it is decoded as it is.
 */
export function splitPlanetPrefix(payload: Uint8Array): { opus: Uint8Array; prefix: 'p00' | 'p10' | 'other' | 'short' } {
  if (payload.byteLength < 2) return { opus: payload, prefix: 'short' };
  const first = payload[0]!;
  return { opus: payload.subarray(1), prefix: first === PLANET_NAMED_PREFIXES[0] ? 'p00' : first === PLANET_NAMED_PREFIXES[1] ? 'p10' : 'other' };
}

/** Loads the codec factory. The result is cached by the caller. */
export type LoadCodecFactory = () => Promise<CodecFactoryLike>;

/**
 * The loader of the packaged and the development app. `workerEntry` is the `process-entry.js` of the line worker: the
 * `@evex/linejs` package (and its `opusscript` dependency) is resolved from the folder of that file.
 */
export function createCodecFactoryLoader(workerEntry: string): LoadCodecFactory {
  let loaded: Promise<CodecFactoryLike> | null = null;
  return () => {
    loaded ??= (async () => {
      const resolved = createRequire(workerEntry).resolve('@evex/linejs/call');
      // The computed specifier keeps the bundler from reading this module into the Main bundle.
      const specifier = pathToFileURL(resolved).href;
      const module = await import(/* @vite-ignore */ specifier) as { opusCodecFactory?: () => Promise<CodecFactoryLike> };
      if (typeof module.opusCodecFactory !== 'function') throw Object.assign(new Error('opus codec factory missing'), { code: 'OPUS_CODEC_MISSING' });
      return module.opusCodecFactory();
    })();
    // A failed load is tried again at the next call.
    loaded.catch(() => { loaded = null; });
    return loaded;
  };
}

/** One encoder and one decoder for one call. */
export class OpusBridge {
  private constructor(private readonly encoder: EncoderLike, private readonly decoder: DecoderLike) {}

  static async create(load: LoadCodecFactory): Promise<OpusBridge> {
    const factory = await load();
    const options = { sampleRate: OPUS_SAMPLE_RATE, channels: 1 };
    const encoder = factory.newEncoder(options);
    try { return new OpusBridge(encoder, factory.newDecoder(options)); } catch (error) { encoder.close?.(); throw error; }
  }

  /** One 20 ms frame of PCM16LE (48 kHz, mono, `OPUS_FRAME_BYTES` bytes) to one Opus packet. Null for a wrong size or when the codec gives none. */
  encode(pcm: Uint8Array): Uint8Array | null {
    if (pcm.byteLength !== OPUS_FRAME_BYTES) return null;
    const samples = new Int16Array(OPUS_FRAME_SAMPLES);
    new Uint8Array(samples.buffer).set(pcm);
    return this.encoder.encode({ samples, sampleRate: OPUS_SAMPLE_RATE, channels: 1 });
  }

  /** One Opus packet to PCM16LE (48 kHz, mono). Null when the packet is not valid. */
  decode(packet: Uint8Array): Uint8Array | null {
    let frame: PcmFrameLike | null;
    try { frame = this.decoder.decode(packet); } catch { return null; }
    if (!frame || frame.sampleRate !== OPUS_SAMPLE_RATE || frame.channels !== 1) return null;
    return new Uint8Array(frame.samples.buffer, frame.samples.byteOffset, frame.samples.byteLength);
  }

  close(): void {
    try { this.encoder.close?.(); } catch { /* the codec is already closed */ }
    try { this.decoder.close?.(); } catch { /* the codec is already closed */ }
  }
}
