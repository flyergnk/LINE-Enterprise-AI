// F4〈系統元件〉送出佇列（〈送出規則〉）。LineBridge 新寫；間隔的做法參考（唯讀）
// D:\LINEJS\apps\desktop\src\main\services\chat-send-queue.ts（上一筆結束時間 + 間隔 - 現在 > 0 才等）。
// 和 LINEJS 不同：LINEJS 是每個聊天室一條佇列、依文字長度決定間隔；LineBridge 照 F4 是全域一條 FIFO，同一時間一筆，
// 每項之間隨機間隔（預設 1–5 秒，由設定傳入）。
// - 一次呼叫的項目（一批）依序送出；不同批依進入佇列的順序，前一批全部結束才開始下一批。
// - 批次策略（skipAfterFailure）：某一項結果是 failed 或 unknown 時，同一批後面的項目都標為 skipped。unknown 不重試。
// - 送出函式拋出例外時當成 unknown（無法確定有沒有送出）。
// - signal 中止後，還沒開始的項目標為 skipped；正在送的那一項不中斷。
// 佇列不寫 send_log、不碰 UIA：每一項做什麼由呼叫者傳入的送出函式決定（F4〈系統元件〉：由 dispatcher 組合）。

/** Error codes of the send queue. `official_line_send_queue_invalid_config`: the interval configuration is invalid (thrown when the queue is created). */
export const SEND_QUEUE_ERROR_CODES = ['official_line_send_queue_invalid_config'] as const;
export type SendQueueErrorCode = typeof SEND_QUEUE_ERROR_CODES[number];

export const QUEUE_SEND_RESULTS = ['sent', 'failed', 'unknown'] as const;
export type QueueSendResult = typeof QUEUE_SEND_RESULTS[number];
export type QueueItemState = QueueSendResult | 'skipped';

export interface SendQueueConfig {
  /** 兩項之間的最短、最長間隔（毫秒），含兩端。 */
  minIntervalMs: number;
  maxIntervalMs: number;
  /** 一項 failed 或 unknown 後，同一批後面的項目標為 skipped。 */
  skipAfterFailure: boolean;
}

/** Defaults of the spec: 1 to 5 seconds between two items, skip the rest of a batch after a failure. The assembly point passes the configured value. */
export const DEFAULT_SEND_QUEUE_CONFIG: SendQueueConfig = { minIntervalMs: 1000, maxIntervalMs: 5000, skipAfterFailure: true };

export interface SendQueueDeps {
  /** 等 `ms` 毫秒；signal 中止時提早結束。 */
  delay: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** 0 以上、小於 1 的亂數。 */
  random: () => number;
  now: () => number;
}

export interface SendQueue {
  /** 把一批項目放進佇列，回傳每一項的結果（順序和 items 相同）。 */
  run<T>(items: readonly T[], send: (item: T, index: number) => Promise<QueueSendResult>, signal?: AbortSignal): Promise<QueueItemState[]>;
}

/** 純函式：亂數 → 間隔（min 到 max 的整數毫秒，含兩端）。 */
export function intervalMs(random: number, config: Pick<SendQueueConfig, 'minIntervalMs' | 'maxIntervalMs'>): number {
  const span = config.maxIntervalMs - config.minIntervalMs;
  return Math.min(config.maxIntervalMs, config.minIntervalMs + Math.floor(random * (span + 1)));
}

/** 純函式：上一筆結束時間（0＝還沒送過）、間隔、現在 → 還要等多久。 */
export function waitBeforeNext(lastEndedAt: number, gap: number, now: number): number {
  if (lastEndedAt <= 0) return 0;
  return Math.max(0, lastEndedAt + gap - now);
}

function isQueueSendResult(value: unknown): value is QueueSendResult {
  return typeof value === 'string' && (QUEUE_SEND_RESULTS as readonly string[]).includes(value);
}

export function defaultDelay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal?.aborted) { resolve(); return; }
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}

export function createSendQueue(config: SendQueueConfig, deps: Partial<SendQueueDeps> = {}): SendQueue {
  if (!(config.minIntervalMs >= 0 && config.maxIntervalMs >= config.minIntervalMs)) {
    const code = 'official_line_send_queue_invalid_config';
    throw Object.assign(new Error(code), { code });
  }
  const delay = deps.delay ?? defaultDelay;
  const random = deps.random ?? Math.random;
  const now = deps.now ?? Date.now;
  let tail: Promise<unknown> = Promise.resolve();
  let lastEndedAt = 0;

  async function runBatch<T>(items: readonly T[], send: (item: T, index: number) => Promise<QueueSendResult>,
    signal: AbortSignal | undefined): Promise<QueueItemState[]> {
    const states: QueueItemState[] = [];
    let stopped = false;
    for (const [index, item] of items.entries()) {
      if (stopped || signal?.aborted) { states.push('skipped'); continue; }
      const wait = waitBeforeNext(lastEndedAt, intervalMs(random(), config), now());
      if (wait > 0) await delay(wait, signal);
      if (signal?.aborted) { states.push('skipped'); continue; }
      let state: QueueSendResult;
      try {
        const result = await send(item, index);
        state = isQueueSendResult(result) ? result : 'unknown';
      } catch {
        state = 'unknown';
      } finally {
        lastEndedAt = now();
      }
      states.push(state);
      if (state !== 'sent' && config.skipAfterFailure) stopped = true;
    }
    return states;
  }

  return {
    run(items, send, signal) {
      const job = tail.then(() => runBatch(items, send, signal));
      tail = job.catch(() => undefined);
      return job;
    },
  };
}
