// Send log: given input data, assert the row that the store gets and the result (fake data in test-fixtures/send-queue-data.ts).
// Ported from the send log cases of LineBridge send-queue.test.ts. The store is a double; the append-only rule is a database trigger
// (migration 188) and is not tested here.
import { describe, expect, it } from 'vitest';
import {
  EXPECTED_CODED_LOWER_RESULT, EXPECTED_DATABASE_RESULT, EXPECTED_ERROR_CODE_PLAIN, EXPECTED_ERROR_CODE_WITH_LOWER, EXPECTED_UNCODED_RESULT,
  FAKE_APPROVAL_LOG_CASES, FAKE_LOG_ERROR_INPUT, FAKE_LOG_INPUT, FAKE_LOG_PLAIN_ERROR_INPUT, FAKE_SEND_ID, fakeCodedLowerError,
  fakeDatabaseError, fakeUncodedError,
} from '../test-fixtures/send-queue-data.js';
import { approvalLogState, createSendLogger, type SendLogRow } from './send-log.js';

function recordingStore() {
  const rows: SendLogRow[] = [];
  return { rows, store: { insertSend: (row: SendLogRow) => { rows.push(row); return Promise.resolve(true); } } };
}

describe('send log state for an approval outcome', () => {
  it('writes nothing for approved, and rejected, expired, cancelled or a store failure with its code', () => {
    for (const [outcome, code, expected] of FAKE_APPROVAL_LOG_CASES) expect(approvalLogState(outcome, code)).toEqual(expected);
  });
});

describe('send log', () => {
  it('writes one row per item with the error code in the form code or code:lower_code', async () => {
    const { rows, store } = recordingStore();
    const logger = createSendLogger(store, () => FAKE_SEND_ID);
    expect(await logger.record(FAKE_LOG_INPUT)).toEqual({ ok: true, sendId: FAKE_SEND_ID });
    await logger.record(FAKE_LOG_ERROR_INPUT);
    await logger.record(FAKE_LOG_PLAIN_ERROR_INPUT);
    expect(rows.map((row) => row.errorCode)).toEqual([null, EXPECTED_ERROR_CODE_WITH_LOWER, EXPECTED_ERROR_CODE_PLAIN]);
    expect(rows[0]).toEqual({ ...FAKE_LOG_INPUT, sendId: FAKE_SEND_ID, errorCode: null, error: undefined });
  });

  it('reports a write failure as a code and keeps the code of the layer below in cause', async () => {
    // Free text of an error (it can hold message content) is not carried out.
    expect(await createSendLogger({ insertSend: () => Promise.reject(fakeDatabaseError()) }).record(FAKE_LOG_INPUT)).toEqual(EXPECTED_DATABASE_RESULT);
    expect(await createSendLogger({ insertSend: () => Promise.reject(fakeCodedLowerError()) }).record(FAKE_LOG_INPUT)).toEqual(EXPECTED_CODED_LOWER_RESULT);
    expect(await createSendLogger({ insertSend: () => Promise.reject(fakeUncodedError()) }).record(FAKE_LOG_INPUT)).toEqual(EXPECTED_UNCODED_RESULT);
  });
});
