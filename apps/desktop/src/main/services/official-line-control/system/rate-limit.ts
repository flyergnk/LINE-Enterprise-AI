// Rate limit component: a global limit of calls per window (spec: 60 per minute).
// The decision is a sliding window: keep the time stamps inside the window; refuse when the count reaches the limit, else record this call.
// The limit and the window length come from the configuration; the decision is the pure function `admitSlidingWindow`,
// and the class only keeps the time stamps and reads the current time. (Port of LineBridge; the logic is from the LINEJS original.)

/** Error codes of the rate limit component. */
export const RATE_LIMIT_ERROR_CODES = ['official_line_rate_limit_exceeded'] as const;
export type RateLimitErrorCode = typeof RATE_LIMIT_ERROR_CODES[number];

export interface RateLimitConfig {
  /** Calls allowed inside the window. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs: number;
}

/** Default of the spec: 60 calls per minute. The assembly point passes the configured value. */
export const DEFAULT_RATE_LIMIT: RateLimitConfig = { limit: 60, windowMs: 60_000 };

/** The rate limit interface: when allowed it records the call and returns true; over the limit it returns false and records nothing. */
export interface RateLimiter {
  tryAcquire(): boolean;
}

export interface SlidingWindowResult {
  admitted: boolean;
  /** 判斷後要保存的時間戳記（只留視窗內的）。 */
  times: number[];
}

/** 純函式：依目前時間 `now` 判斷這次是否允許（LINEJS checkExternalRateLimit 的邏輯）。 */
export function admitSlidingWindow(times: readonly number[], now: number, config: RateLimitConfig): SlidingWindowResult {
  const cutoff = now - config.windowMs;
  const kept = times.filter((ts) => ts > cutoff);
  if (kept.length >= config.limit) return { admitted: false, times: kept };
  kept.push(now);
  return { admitted: true, times: kept };
}

export class SlidingWindowRateLimiter implements RateLimiter {
  private times: number[] = [];

  constructor(private readonly config: RateLimitConfig) {}

  tryAcquire(): boolean {
    const result = admitSlidingWindow(this.times, Date.now(), this.config);
    this.times = result.times;
    return result.admitted;
  }
}
