// T3.1 速率限制：給定時間戳記與目前時間（tests/fixtures/system-rate-limit-data.ts 的假資料），斷言是否允許與保存的時間戳記。
// 不用計時器（ASTRA_REVIEW §2.5）。
import { describe, expect, it } from 'vitest';
import { admitSlidingWindow } from './rate-limit.js';
import {
  EXPECTED_AT_CUTOFF, EXPECTED_BEFORE_CUTOFF, EXPECTED_BURST_ADMITTED, EXPECTED_BURST_TIMES, FAKE_AT_CUTOFF_NOW, FAKE_BEFORE_CUTOFF_NOW,
  FAKE_BURST_COUNT, FAKE_BURST_START, FAKE_BURST_STEP_MS, FAKE_CONFIGURED_CASES, FAKE_FULL_TIMES, FAKE_PER_MINUTE_60,
} from '../test-fixtures/system-rate-limit-data.js';

describe('admitSlidingWindow', () => {
  it('admits up to the limit within one window and records each admitted time', () => {
    let times: number[] = [];
    const admitted: boolean[] = [];
    for (let i = 0; i < FAKE_BURST_COUNT; i += 1) {
      const result = admitSlidingWindow(times, FAKE_BURST_START + i * FAKE_BURST_STEP_MS, FAKE_PER_MINUTE_60);
      admitted.push(result.admitted);
      times = result.times;
    }
    expect(admitted).toEqual(EXPECTED_BURST_ADMITTED);
    expect(times).toEqual(EXPECTED_BURST_TIMES);
  });

  it('drops times at or before the window cutoff and admits again', () => {
    expect(admitSlidingWindow([...FAKE_FULL_TIMES], FAKE_BEFORE_CUTOFF_NOW, FAKE_PER_MINUTE_60)).toEqual(EXPECTED_BEFORE_CUTOFF);
    expect(admitSlidingWindow([...FAKE_FULL_TIMES], FAKE_AT_CUTOFF_NOW, FAKE_PER_MINUTE_60)).toEqual(EXPECTED_AT_CUTOFF);
  });

  it('uses the configured limit and window', () => {
    for (const [times, now, config, expected] of FAKE_CONFIGURED_CASES) {
      expect(admitSlidingWindow([...times], now, config)).toEqual(expected);
    }
  });
});
