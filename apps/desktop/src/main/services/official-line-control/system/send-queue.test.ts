// Send queue: given input data, assert output data (the fake data is in test-fixtures/send-queue-data.ts).
// The wait of the queue uses an injected delay (it ends at once), no fake timer; the test asserts only the result of each item and the return values of the pure functions.
// The send log tests of the LineBridge file are in send-log.test.ts.
import { describe, expect, it } from 'vitest';
import {
  EXPECTED_INVALID_CONFIG_ERROR, FAKE_ALL_SENT, FAKE_CANCELLED_BATCH, FAKE_NO_SKIP_QUEUE_CONFIG, FAKE_CLEAN_BATCH, FAKE_FAILING_BATCH,
  FAKE_INTERVAL_CASES, FAKE_NO_SKIP, FAKE_NOW, FAKE_QUEUE_CONFIG, FAKE_RANDOM, FAKE_REVERSED_MIN_INTERVAL_MS, FAKE_SEND_ERROR_MESSAGE,
  FAKE_SKIP_AFTER_FAILED, FAKE_SKIP_AFTER_UNKNOWN, FAKE_THROW_IS_UNKNOWN, FAKE_THROW_ITEM, FAKE_WAIT_CASES,
} from '../test-fixtures/send-queue-data.js';
import { createSendQueue, intervalMs, waitBeforeNext, type QueueSendResult } from './send-queue.js';

const immediate = { delay: () => Promise.resolve(), random: () => FAKE_RANDOM, now: () => FAKE_NOW };

/** 每一項的結果由 items 本身決定（item 就是結果，或 'throw'）。 */
const sendAs = (item: QueueSendResult | typeof FAKE_THROW_ITEM): Promise<QueueSendResult> =>
  item === FAKE_THROW_ITEM ? Promise.reject(new Error(FAKE_SEND_ERROR_MESSAGE)) : Promise.resolve(item);

describe('send queue', () => {
  it('returns each result in order when every item is sent', async () => {
    const queue = createSendQueue(FAKE_QUEUE_CONFIG, immediate);
    expect(await queue.run(FAKE_ALL_SENT.items, sendAs)).toEqual(FAKE_ALL_SENT.expected);
  });

  it('marks the rest of the batch skipped after failed or unknown, and does not retry', async () => {
    const queue = createSendQueue(FAKE_QUEUE_CONFIG, immediate);
    expect(await queue.run(FAKE_SKIP_AFTER_FAILED.items, sendAs)).toEqual(FAKE_SKIP_AFTER_FAILED.expected);
    expect(await queue.run(FAKE_SKIP_AFTER_UNKNOWN.items, sendAs)).toEqual(FAKE_SKIP_AFTER_UNKNOWN.expected);
  });

  it('treats a send that throws as unknown', async () => {
    const queue = createSendQueue(FAKE_QUEUE_CONFIG, immediate);
    expect(await queue.run(FAKE_THROW_IS_UNKNOWN.items, sendAs)).toEqual(FAKE_THROW_IS_UNKNOWN.expected);
  });

  it('keeps going after a failure when the batch strategy is off', async () => {
    const queue = createSendQueue(FAKE_NO_SKIP_QUEUE_CONFIG, immediate);
    expect(await queue.run(FAKE_NO_SKIP.items, sendAs)).toEqual(FAKE_NO_SKIP.expected);
  });

  it('a later batch is not affected by a failure in an earlier one', async () => {
    const queue = createSendQueue(FAKE_QUEUE_CONFIG, immediate);
    const [first, second] = await Promise.all([
      queue.run(FAKE_FAILING_BATCH.items, sendAs),
      queue.run(FAKE_CLEAN_BATCH.items, sendAs),
    ]);
    expect(first).toEqual(FAKE_FAILING_BATCH.expected);
    expect(second).toEqual(FAKE_CLEAN_BATCH.expected);
  });

  it('marks every item skipped when the batch is cancelled before it starts', async () => {
    const controller = new AbortController();
    controller.abort();
    const queue = createSendQueue(FAKE_QUEUE_CONFIG, immediate);
    expect(await queue.run(FAKE_CANCELLED_BATCH.items, sendAs, controller.signal)).toEqual(FAKE_CANCELLED_BATCH.expected);
  });

  it('refuses an interval range that is reversed', () => {
    expect(() => createSendQueue({ ...FAKE_QUEUE_CONFIG, minIntervalMs: FAKE_REVERSED_MIN_INTERVAL_MS }, immediate)).toThrow(EXPECTED_INVALID_CONFIG_ERROR);
  });
});

describe('send queue interval', () => {
  it('maps the random value onto the whole range, both ends included', () => {
    for (const [random, config, expected] of FAKE_INTERVAL_CASES) expect(intervalMs(random, config)).toBe(expected);
  });

  it('waits only for what is left of the interval since the last send ended', () => {
    for (const [lastEnd, interval, now, expected] of FAKE_WAIT_CASES) expect(waitBeforeNext(lastEnd, interval, now)).toBe(expected);
  });
});
