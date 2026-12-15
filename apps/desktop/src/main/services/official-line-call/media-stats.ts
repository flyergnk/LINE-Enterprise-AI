// Helpers of the media stage records of an Agent account call (docs/architecture/agent-line-call.md).
// They hold counts, byte sizes and peak levels only. No audio content, no transcript and no text is kept or logged.

/** Time between two periodic media stage records of a call (ms). */
export const MEDIA_STATS_INTERVAL_MS = 5_000;
/** Periodic records of one owner for one call. After them, only the record at the end of the call is written. */
export const MEDIA_STATS_PERIODIC_LIMIT = 4;
/** The peak level of a window with no sample (dBFS). */
export const SILENT_DBFS = -99;

/** A count for an `info` field: whole, not negative, at most `cap`. */
export function statCount(value: number, cap = 99_999): number {
  return Math.min(cap, Math.max(0, Math.trunc(Number.isFinite(value) ? value : 0)));
}

/** Largest sample magnitude of PCM16LE since the last `take`. The result is a whole number of dBFS (0 is full scale). */
export class PeakMeter {
  private peak = 0;

  add(pcm: Uint8Array): void {
    const samples = Math.floor(pcm.byteLength / 2);
    if (samples === 0) return;
    const view = new DataView(pcm.buffer, pcm.byteOffset, samples * 2);
    let peak = this.peak;
    for (let index = 0; index < samples; index += 1) {
      const value = Math.abs(view.getInt16(index * 2, true));
      if (value > peak) peak = value;
    }
    this.peak = peak;
  }

  /** The peak level since the last call, then a reset. `SILENT_DBFS` when no sample or only zero samples came. */
  take(): number {
    const peak = this.peak;
    this.peak = 0;
    if (peak === 0) return SILENT_DBFS;
    return Math.max(SILENT_DBFS, Math.min(0, Math.round(20 * Math.log10(peak / 32768))));
  }
}
