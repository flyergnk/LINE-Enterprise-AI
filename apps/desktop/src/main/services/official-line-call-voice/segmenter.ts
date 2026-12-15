/**
 * Volume-based utterance segmenter with an adaptive noise floor. This class does no I/O.
 * - 20 ms windows (320 samples at 16000 Hz, PCM16 mono). Level of a window = 20 * log10(RMS / 32768) dBFS.
 * - Noise floor: a fast fall and a slow rise of the level of the windows that are not loud (time constant about 2 s). The first
 *   200 ms only measure the floor (the minimum level); no utterance starts in that time. The floor never goes below -70 dBFS.
 * - A window is loud when its level is at least floor + margin and at least -40 dBFS (the absolute minimum, RMS 0.01).
 *   The margin is 12 dB; it is 22 dB for the start of an utterance while `guard()` is true (the Agent speaks or spoke less than 400 ms ago: echo guard).
 * - An utterance starts when 10 windows (200 ms) in a row are loud (a gap of up to 2 windows is allowed). The windows of that run belong to the utterance.
 * - After the start, a loud window (margin 12 dB) continues the utterance. Silent windows are kept; after 700 ms of silence the utterance ends.
 * - The utterance is emitted only when its data (silence tail included) is longer than 16000 bytes (0.5 s).
 * - Maximum length 30 s: at the cap the utterance is emitted (reason `max`) and the speech goes on in a new utterance. Stationary noise: when the level of the last second varies by less than 5 dB (p90 - p10) after 1.5 s of utterance,
 *   the utterance is dropped (never emitted) and the floor is set to the median level.
 */

export const SEGMENT_SAMPLE_RATE = 16000;
export const SEGMENT_WINDOW_SAMPLES = 320;
export const SEGMENT_WINDOW_BYTES = SEGMENT_WINDOW_SAMPLES * 2;
/** The absolute minimum level for a loud window: RMS 0.01 of full scale. */
export const SEGMENT_MIN_DBFS = -40;
export const SEGMENT_MARGIN_DB = 12;
export const SEGMENT_GUARD_MARGIN_DB = 22;
export const SEGMENT_START_WINDOWS = 10;
export const SEGMENT_START_GAP_WINDOWS = 2;
export const SEGMENT_CALIBRATION_WINDOWS = 10;
export const SEGMENT_SILENCE_END_MS = 700;
export const SEGMENT_MIN_BYTES_EXCLUSIVE = 16000;
const FLOOR_MIN_DBFS = -70;
const FLOOR_FALL = 0.2;
const FLOOR_RISE = 0.01;
/** The cap of one utterance: 30 s of PCM16 at 16000 Hz. */
export const SEGMENT_MAX_BYTES = 30 * SEGMENT_SAMPLE_RATE * 2;
const WINDOW_MS = 20;
const STATIONARY_WINDOWS = 50;
const STATIONARY_RANGE_DB = 5;
const STATIONARY_MIN_BYTES = 1.5 * SEGMENT_SAMPLE_RATE * 2;

export type SegmenterHandlers = {
  /** The start of an utterance (200 ms of loud windows). Used for barge-in. */
  onSpeechStart?: () => void;
  /** End of an utterance. `pcm` is PCM16 mono 16000 Hz. */
  onUtterance: (pcm: Buffer, durationMs: number, reason?: 'max') => void;
  /** True while the Agent speaks or spoke less than 400 ms ago: the start margin is then 22 dB. */
  guard?: () => boolean;
};

export class UtteranceSegmenter {
  private pending: Buffer = Buffer.alloc(0);
  private chunks: Buffer[] = [];
  private bytes = 0;
  private silentMs = 0;
  private inSpeech = false;
  private floorDb = FLOOR_MIN_DBFS;
  private calibrated = 0;
  private candidate: Buffer[] = [];
  private candidateLoud = 0;
  private candidateGap = 0;
  private levels: number[] = [];
  /** False after the length cap until the next loud window (the continuation then has only a silence tail). */
  private loudSinceCap = true;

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

  /** Ends an open utterance with the same length rule as at the normal end. */
  flush(): void {
    if (this.inSpeech && this.bytes > SEGMENT_MIN_BYTES_EXCLUSIVE && this.loudSinceCap) this.emit();
    this.clearUtterance();
  }

  /** Drops all state without emitting (the noise floor stays). */
  reset(): void {
    this.pending = Buffer.alloc(0);
    this.clearUtterance();
  }

  get isInSpeech(): boolean { return this.inSpeech; }

  /** The noise floor in dBFS (for tests and records). */
  get noiseFloorDb(): number { return this.floorDb; }

  private window(data: Buffer): void {
    let sum = 0;
    for (let index = 0; index < SEGMENT_WINDOW_SAMPLES; index += 1) {
      const sample = data.readInt16LE(index * 2);
      sum += sample * sample;
    }
    const rms = Math.sqrt(sum / SEGMENT_WINDOW_SAMPLES) / 32768;
    const db = rms > 0 ? 20 * Math.log10(rms) : -100;

    if (this.calibrated < SEGMENT_CALIBRATION_WINDOWS) {
      this.floorDb = this.calibrated === 0 ? Math.max(FLOOR_MIN_DBFS, db) : Math.max(FLOOR_MIN_DBFS, Math.min(this.floorDb, db));
      this.calibrated += 1;
      return;
    }

    const continueLoud = db >= Math.max(SEGMENT_MIN_DBFS, this.floorDb + SEGMENT_MARGIN_DB);
    if (this.inSpeech) {
      this.chunks.push(Buffer.from(data)); this.bytes += data.length;
      // The length cap: the utterance ends at 30 s of audio and goes to the recognition as a normal utterance. The speech goes on in a new utterance.
      if (this.bytes >= SEGMENT_MAX_BYTES) {
        this.emit('max');
        this.chunks = [];
        this.bytes = 0;
        this.silentMs = 0;
        this.levels = [];
        this.loudSinceCap = false;
        return;
      }
      // Stationary noise: the level of the last second varies by less than 5 dB (p90 - p10). Speech varies more. The utterance is dropped and the floor follows the noise.
      this.levels.push(db);
      if (this.levels.length > STATIONARY_WINDOWS) this.levels.shift();
      if (this.levels.length === STATIONARY_WINDOWS && this.bytes >= STATIONARY_MIN_BYTES) {
        const sorted = [...this.levels].sort((left, right) => left - right);
        if (sorted[Math.floor(STATIONARY_WINDOWS * 0.9)]! - sorted[Math.floor(STATIONARY_WINDOWS * 0.1)]! < STATIONARY_RANGE_DB) {
          this.floorDb = Math.max(FLOOR_MIN_DBFS, sorted[Math.floor(STATIONARY_WINDOWS / 2)]!);
          this.clearUtterance();
          return;
        }
      }
      if (continueLoud) { this.silentMs = 0; this.loudSinceCap = true; return; }
      this.updateFloor(db);
      this.silentMs += WINDOW_MS;
      if (this.silentMs >= SEGMENT_SILENCE_END_MS) {
        // After the length cap, a continuation that has no loud window (only the silence tail) is discarded.
        if (this.bytes > SEGMENT_MIN_BYTES_EXCLUSIVE && this.loudSinceCap) this.emit();
        this.clearUtterance();
      }
      return;
    }

    const margin = this.handlers.guard?.() ? SEGMENT_GUARD_MARGIN_DB : SEGMENT_MARGIN_DB;
    const startLoud = db >= Math.max(SEGMENT_MIN_DBFS, this.floorDb + margin);
    if (startLoud) {
      this.candidate.push(Buffer.from(data));
      this.candidateLoud += 1;
      this.candidateGap = 0;
      if (this.candidateLoud >= SEGMENT_START_WINDOWS) {
        this.inSpeech = true;
        this.chunks = this.candidate;
        this.bytes = this.chunks.reduce((total, chunk) => total + chunk.length, 0);
        this.silentMs = 0;
        this.candidate = [];
        this.candidateLoud = 0;
        this.handlers.onSpeechStart?.();
      }
      return;
    }
    if (this.candidateLoud > 0 && this.candidateGap < SEGMENT_START_GAP_WINDOWS) {
      this.candidate.push(Buffer.from(data));
      this.candidateGap += 1;
      return;
    }
    this.candidate = [];
    this.candidateLoud = 0;
    this.candidateGap = 0;
    this.updateFloor(db);
  }

  /** Fast fall, slow rise. Only windows that are not loud update the floor. */
  private updateFloor(db: number): void {
    const next = db < this.floorDb ? this.floorDb + (db - this.floorDb) * FLOOR_FALL : this.floorDb + (db - this.floorDb) * FLOOR_RISE;
    this.floorDb = Math.max(FLOOR_MIN_DBFS, next);
  }

  private emit(reason?: 'max'): void {
    const pcm = Buffer.concat(this.chunks);
    this.handlers.onUtterance(pcm, Math.round((pcm.length / 2 / SEGMENT_SAMPLE_RATE) * 1000), reason);
  }

  private clearUtterance(): void {
    this.chunks = [];
    this.bytes = 0;
    this.silentMs = 0;
    this.inSpeech = false;
    this.candidate = [];
    this.candidateLoud = 0;
    this.candidateGap = 0;
    this.levels = [];
    this.loudSinceCap = true;
  }
}
