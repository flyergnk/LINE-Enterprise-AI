// system-rate-limit 測試的假資料：假的速率限制設定、時間戳記與預期結果。不含任何真實使用者資料。

/** 每分鐘 60 次的假設定。 */
export const FAKE_PER_MINUTE_60 = { limit: 60, windowMs: 60_000 } as const;

/** 一個視窗內連續送出的假時間：從 FAKE_BURST_START 起每 FAKE_BURST_STEP_MS 一次，共 FAKE_BURST_COUNT 次。 */
export const FAKE_BURST_START = 1_000_000;
export const FAKE_BURST_STEP_MS = 100;
export const FAKE_BURST_COUNT = 61;
/** 連續送出後，預期每一次是否允許：前 60 次允許，第 61 次拒絕。 */
export const EXPECTED_BURST_ADMITTED: readonly boolean[] = [...Array.from({ length: 60 }, () => true), false];
/** 連續送出後，預期保存的時間戳記。 */
export const EXPECTED_BURST_TIMES: readonly number[] = Array.from({ length: 60 }, (_, i) => FAKE_BURST_START + i * FAKE_BURST_STEP_MS);

/** 已滿的視窗：60 個假時間戳記 1000..1059。 */
export const FAKE_FULL_TIMES: readonly number[] = Array.from({ length: 60 }, (_, i) => 1_000 + i);
/** 視窗截止點前一刻與剛好截止時的目前時間。 */
export const FAKE_BEFORE_CUTOFF_NOW = 60_999;
export const FAKE_AT_CUTOFF_NOW = 61_000;
export const EXPECTED_BEFORE_CUTOFF = { admitted: false, times: FAKE_FULL_TIMES };
export const EXPECTED_AT_CUTOFF = { admitted: true, times: [...FAKE_FULL_TIMES.slice(1), FAKE_AT_CUTOFF_NOW] };

/** 自訂設定的案例：[時間戳記, 目前時間, 設定, 預期結果]。 */
export const FAKE_CONFIGURED_CASES = [
  [[10, 20], 30, { limit: 2, windowMs: 100 }, { admitted: false, times: [10, 20] }],
  [[10, 20], 115, { limit: 2, windowMs: 100 }, { admitted: true, times: [20, 115] }],
] as const;
