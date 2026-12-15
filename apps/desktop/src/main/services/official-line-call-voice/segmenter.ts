/**
 * Volume-based utterance segmenter. Same rule as LoopStt.cs of the manual test:
 * - 20 ms windows (320 samples at 16000 Hz, PCM16 mono).
 * - A window is loud when RMS / 32768 is greater than 0.01.
 * - A loud window starts or continues an utterance. Windows before the first loud window are dropped (no pre-roll).
 * - Silent windows after the start are kept. After 700 ms of silence the utterance ends.
 * - The utterance is emitted only when its data (silence tail included) is longer than 16000 bytes (0.5 s).
 * - No maximum length.
 * This class does no I/O.
 */

export const SEGMENT_SAMPLE_RATE = 16000;
export const SEGMENT_WINDOW_SAMPLES = 320;
export const SEGMENT_WINDOW_BYTES = SEGMENT_WINDOW_SAMPLES * 2;
export const SEGMENT_RMS_THRESHOLD = 0.01;
export const SEGMENT_SILENCE_END_MS = 700;
export const SEGMENT_MIN_BYTES_EXCLUSIVE = 16000;
const WINDOW_MS = 20;

export type SegmenterHandlers = {
  /** First loud window of an utterance (used for barge-in). */
  onSpeechStart?: () => void;
  /** End of an utterance. `pcm` is PCM16 mono 16000 Hz. */
  onUtterance: (pcm: Buffer, durationMs: number) => void;
};

export class UtteranceSegmenter {
  private pending: Buffer = Buffer.alloc(0);
  private chunks: Buffer[] = [];
  private bytes = 0;
  private silentMs = 0;
  private inSpeech = false;

  constructor(private readonly handlers: SegmenterHandlers) {}

  /** Accepts PCM16 mono 16000 Hz of any length (normally one 20 ms frame of 640 bytes). */
  push(frame: Buffer): void {
    this.pending = this.pending.length === 0 ? frame : Buffer.concat([this.pending, frame]);
    let offset = 0;
    while (this.pending.length - offset >= SEGMENT_WINDOW_BYTES) {
      this.window(this.pending.subarray(offset, offset + SEGMENT_WINDOW_BYTES));
      offset += SEGMENT_WINDOW_BYTES;
    }
    this.pending = offset === 0 ? this.pending : Buffer.from(this.pending.subarray(offset));
  }

  /** Ends an open utterance with the same length rule as at the normal end (end of capture in LoopStt.cs). */
  flush(): void {
    if (this.inSpeech && this.bytes > SEGMENT_MIN_BYTES_EXCLUSIVE) this.emit();
    this.clearUtterance();
  }

  /** Drops all state without emitting. */
  reset(): void {
    this.pending = Buffer.alloc(0);
    this.clearUtterance();
  }

  get isInSpeech(): boolean { return this.inSpeech; }

  private window(data: Buffer): void {
    let sum = 0;
    for (let index = 0; index < SEGMENT_WINDOW_SAMPLES; index += 1) {
      const sample = data.readInt16LE(index * 2);
      sum += sample * sample;
    }
    const rms = Math.sqrt(sum / SEGMENT_WINDOW_SAMPLES) / 32768;
    const loud = rms > SEGMENT_RMS_THRESHOLD;
    if (loud && !this.inSpeech) this.handlers.onSpeechStart?.();
    if (loud || this.inSpeech) { this.chunks.push(Buffer.from(data)); this.bytes += data.length; }
    if (loud) {
      this.inSpeech = true;
      this.silentMs = 0;
    } else if (this.inSpeech) {
      this.silentMs += WINDOW_MS;
      if (this.silentMs >= SEGMENT_SILENCE_END_MS) {
        if (this.bytes > SEGMENT_MIN_BYTES_EXCLUSIVE) this.emit();
        this.clearUtterance();
      }
    }
  }

  private emit(): void {
    const pcm = Buffer.concat(this.chunks);
    this.handlers.onUtterance(pcm, Math.round((pcm.length / 2 / SEGMENT_SAMPLE_RATE) * 1000));
  }

  private clearUtterance(): void {
    this.chunks = [];
    this.bytes = 0;
    this.silentMs = 0;
    this.inSpeech = false;
  }
}
