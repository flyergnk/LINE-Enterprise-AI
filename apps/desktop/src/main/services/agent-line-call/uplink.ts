// The uplink of an Agent account call: PCM16LE mono (any supported rate) in, one Opus packet out for each 20 ms.
// It has the shape of a LineMedia playback session, so the voice routes use it in place of `LineMedia.exe play`.
// The queue holds at most 120 s of audio. A write that does not fit is refused as a whole with the code `media_queue_full`
// (the same rule and code as the playback of the media client). No audio is logged or kept after the call.
import { resamplePcm16 } from '../official-line-call/audio-resample.js';
import type { PlaybackHandlers, PlaybackSession } from '../official-line-call/index.js';
import { OPUS_FRAME_BYTES, OPUS_SAMPLE_RATE } from './opus-codec.js';

export const UPLINK_FRAME_MS = 20;
export const UPLINK_MAX_QUEUE_MS = 120_000;
const MAX_QUEUED_FRAMES = UPLINK_MAX_QUEUE_MS / UPLINK_FRAME_MS;

export interface UplinkOptions {
  /** One Opus packet is made from one 20 ms frame (48 kHz PCM16LE mono). Null: the codec gave no packet; the frame is skipped. */
  encode(frame: Uint8Array): Uint8Array | null;
  /** Sends one Opus packet to the call. */
  send(packet: Uint8Array): void;
  /** Called with the number of 20 ms frames that one write put in the queue (a count for the media stage records). */
  onQueued?(frames: number): void;
  now?(): number;
}

/** The uplink of one call. `open(rate, handlers)` gives one playback session; a new session replaces the older one. */
export class Uplink {
  private readonly queue: Uint8Array[] = [];
  private timer: NodeJS.Timeout | null = null;
  private anchor = 0;
  private ticks = 0;
  private playedMs = 0;
  private handlers: PlaybackHandlers = {};
  private closed = false;
  private active = false;
  /** Bytes of a frame that is not complete yet (at 48 kHz). */
  private rest: Uint8Array = new Uint8Array(0);

  constructor(private readonly options: UplinkOptions) {}

  /** True while a writer is open. Only one writer plays into a call at a time. */
  get busy(): boolean { return this.active; }

  /**
   * Opens a playback session for audio at `sampleRate`. One writer at a time: while a writer is open, a second `open` is refused with the
   * code `media_uplink_busy` (given to `onError`) and gets an inert session. After the open writer closes, a new writer can open.
   */
  open(sampleRate: number, handlers: PlaybackHandlers = {}): PlaybackSession {
    if (this.active || this.closed) {
      queueMicrotask(() => handlers.onError?.(this.closed ? 'call_not_active' : 'media_uplink_busy'));
      return { write: () => undefined, flush: () => undefined, end: () => undefined, close: () => undefined };
    }
    this.active = true;
    this.handlers = handlers;
    this.playedMs = 0;
    queueMicrotask(() => handlers.onReady?.({ rate: OPUS_SAMPLE_RATE, channels: 1, bits: 16, float: false, inputRate: sampleRate }));
    return {
      write: (pcm) => this.write(pcm, sampleRate, handlers),
      // A flush empties the queue, so the writer is idle: it gets `onIdle` (the same as the `idle` event of a `LineMedia.exe play` flush).
      flush: () => {
        this.flush();
        if (this.handlers === handlers) { try { handlers.onIdle?.(); } catch { /* the handler is an observer */ } }
      },
      end: () => { /* the queued frames play out; the timer stops when the queue is empty */ },
      close: () => {
        // Only the open writer closes the uplink; a repeated close of an old session does nothing.
        if (this.handlers !== handlers) return;
        this.flush();
        this.handlers = {};
        this.active = false;
      },
    };
  }

  /** Milliseconds of audio that wait in the queue. */
  queuedMs(): number { return this.queue.length * UPLINK_FRAME_MS; }

  /** Stops the clock and drops the queue (the call ended). */
  close(): void {
    this.closed = true;
    this.flush();
  }

  private write(pcm: Uint8Array, sampleRate: number, handlers: PlaybackHandlers): void {
    if (this.closed || this.handlers !== handlers) return;
    const even = pcm.byteLength - (pcm.byteLength % 2);
    const converted = resamplePcm16(pcm.subarray(0, even), sampleRate, OPUS_SAMPLE_RATE);
    let joined = new Uint8Array(this.rest.byteLength + converted.byteLength);
    joined.set(this.rest, 0);
    joined.set(converted, this.rest.byteLength);
    // The queue is empty and the data is less than one frame (the last chunk of a speech): pad it with silence to one frame, so it plays and the writer reports idle.
    if (this.queue.length === 0 && !this.timer && joined.byteLength > 0 && joined.byteLength < OPUS_FRAME_BYTES) {
      const padded = new Uint8Array(OPUS_FRAME_BYTES);
      padded.set(joined, 0);
      joined = padded;
    }
    const whole = joined.byteLength - (joined.byteLength % OPUS_FRAME_BYTES);
    const frames = whole / OPUS_FRAME_BYTES;
    if (this.queue.length + frames > MAX_QUEUED_FRAMES) { handlers.onError?.('media_queue_full'); return; }
    for (let offset = 0; offset < whole; offset += OPUS_FRAME_BYTES) this.queue.push(joined.slice(offset, offset + OPUS_FRAME_BYTES));
    this.rest = joined.slice(whole);
    if (frames > 0) { try { this.options.onQueued?.(frames); } catch { /* the counter is an observer */ } }
    this.start();
    // Nothing to play (an empty write): the writer is idle.
    if (this.queue.length === 0 && !this.timer) { try { handlers.onIdle?.(); } catch { /* the handler is an observer */ } }
  }

  private flush(): void {
    this.queue.length = 0;
    this.rest = new Uint8Array(0);
    this.stopTimer();
  }

  private stopTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Starts the 20 ms clock when it does not run. The clock sends one frame at each tick, from an anchor time, so a late tick does not shift the next ones. */
  private start(): void {
    if (this.timer || this.queue.length === 0) return;
    this.anchor = (this.options.now ?? Date.now)();
    this.ticks = 0;
    this.timer = setTimeout(() => this.tick(), 0);
  }

  private tick(): void {
    this.timer = null;
    if (this.closed) return;
    const frame = this.queue.shift();
    if (frame) {
      const packet = this.options.encode(frame);
      if (packet) {
        try { this.options.send(packet); } catch { /* the call port is closed: the call ends in the owner */ }
      }
      this.playedMs += UPLINK_FRAME_MS;
      this.handlers.onPlayed?.(this.playedMs);
    }
    if (this.queue.length === 0) {
      this.handlers.onIdle?.();
      return;
    }
    this.ticks += 1;
    const wait = Math.max(0, this.anchor + this.ticks * UPLINK_FRAME_MS - (this.options.now ?? Date.now)());
    this.timer = setTimeout(() => this.tick(), wait);
  }
}
