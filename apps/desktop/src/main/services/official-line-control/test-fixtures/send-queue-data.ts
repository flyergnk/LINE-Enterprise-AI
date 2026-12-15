// send-queue 測試的假資料：假的佇列設定、每一項的假結果與預期輸出、假的送出紀錄與假錯誤。不含任何真實使用者資料。
import { FAKE_ACCOUNT_ID, FAKE_DIRECT } from './permissions.js';

/** 假的佇列設定：間隔 1–5 秒，失敗後略過同一批的其餘項目。 */
export const FAKE_QUEUE_CONFIG = { minIntervalMs: 1000, maxIntervalMs: 5000, skipAfterFailure: true };
/** 同樣的間隔，但失敗後不略過（skipAfterFailure 關閉）。 */
export const FAKE_NO_SKIP_QUEUE_CONFIG = { ...FAKE_QUEUE_CONFIG, skipAfterFailure: false };
/** 間隔範圍顛倒的設定與預期錯誤。 */
export const FAKE_REVERSED_MIN_INTERVAL_MS = 6000;
export const EXPECTED_INVALID_CONFIG_ERROR = 'official_line_send_queue_invalid_config';
/** 立即結束的等待、固定的亂數與時間。 */
export const FAKE_RANDOM = 0.5;
export const FAKE_NOW = 1_000_000;
/** 讓假送出丟出例外的項目標記，與它丟出的假錯誤訊息。 */
export const FAKE_THROW_ITEM = 'throw';
export const FAKE_SEND_ERROR_MESSAGE = 'fake';

/** [每一項的結果（或 'throw'）, 預期回傳]，skipAfterFailure 開啟。 */
export const FAKE_ALL_SENT = { items: ['sent', 'sent', 'sent'], expected: ['sent', 'sent', 'sent'] } as const;
export const FAKE_SKIP_AFTER_FAILED = { items: ['sent', 'failed', 'sent', 'sent'], expected: ['sent', 'failed', 'skipped', 'skipped'] } as const;
export const FAKE_SKIP_AFTER_UNKNOWN = { items: ['unknown', 'sent'], expected: ['unknown', 'skipped'] } as const;
export const FAKE_THROW_IS_UNKNOWN = { items: ['sent', 'throw', 'sent'], expected: ['sent', 'unknown', 'skipped'] } as const;
/** skipAfterFailure 關閉時。 */
export const FAKE_NO_SKIP = { items: ['failed', 'sent', 'unknown', 'sent'], expected: ['failed', 'sent', 'unknown', 'sent'] } as const;
/** 兩批同時進行：第一批失敗不影響第二批。 */
export const FAKE_FAILING_BATCH = { items: ['failed', 'sent'], expected: ['failed', 'skipped'] } as const;
export const FAKE_CLEAN_BATCH = { items: ['sent', 'sent'], expected: ['sent', 'sent'] } as const;
/** 開始前就取消：全部略過。 */
export const FAKE_CANCELLED_BATCH = { items: ['sent', 'sent'], expected: ['skipped', 'skipped'] } as const;

/** [亂數, 設定, 預期間隔]。 */
export const FAKE_INTERVAL_CASES = [
  [0, FAKE_QUEUE_CONFIG, 1000],
  [0.5, FAKE_QUEUE_CONFIG, 3000],
  [0.99999999, FAKE_QUEUE_CONFIG, 5000],
  [0.7, { minIntervalMs: 2000, maxIntervalMs: 2000 }, 2000],
] as const;
/** [上次送出結束時間, 間隔, 目前時間, 預期等待]。 */
export const FAKE_WAIT_CASES = [
  [0, 3000, 50_000, 0],
  [50_000, 3000, 51_000, 2000],
  [50_000, 3000, 60_000, 0],
] as const;

/** [approval outcome, error code, expected status and error code for the send log]. */
export const FAKE_APPROVAL_LOG_CASES = [
  ['approved', undefined, null],
  ['rejected', 'official_line_approval_rejected', { state: 'rejected', error: 'official_line_approval_rejected' }],
  ['expired', 'official_line_approval_expired', { state: 'expired', error: 'official_line_approval_expired' }],
  ['cancelled', undefined, { state: 'expired', error: 'official_line_approval_cancelled' }],
  ['error', undefined, { state: 'failed', error: 'official_line_approval_store_failed' }],
] as const;

/** The log input of one item. It has no message text, file name or path. */
export const FAKE_LOG_INPUT = { callId: '00000000-0000-4000-8000-000000000001', itemIndex: 0, accountId: FAKE_ACCOUNT_ID,
  chatType: FAKE_DIRECT.chatType, chatId: FAKE_DIRECT.chatId, action: 'send', itemKind: 'text', status: 'sent', error: null,
  principalId: 'internal:ui', origin: 'ui', targetMessageId: null } as const;
/** An item with an error and a code of the layer below, and the stored error code that it must get. */
export const FAKE_LOG_ERROR_INPUT = { ...FAKE_LOG_INPUT, status: 'failed', error: { code: 'official_line_send_failed', lowerCode: 'chat_not_found' } } as const;
export const EXPECTED_ERROR_CODE_WITH_LOWER = 'official_line_send_failed:chat_not_found';
/** An error without a code of the layer below. */
export const FAKE_LOG_PLAIN_ERROR_INPUT = { ...FAKE_LOG_INPUT, status: 'denied', error: { code: 'official_line_permission_denied' } } as const;
export const EXPECTED_ERROR_CODE_PLAIN = 'official_line_permission_denied';
/** The fixed ids that newId makes. */
export const FAKE_SEND_ID = '00000000-0000-4000-8000-0000000000aa';

/** Errors that the store double throws, and the result that the logger must return. The code of the layer below stays in cause. */
export const fakeDatabaseError = () => Object.assign(new Error('value too long for type character varying'), { code: '22001' });
export const EXPECTED_DATABASE_RESULT = { ok: false, code: 'official_line_send_log_write_failed', cause: '22001' };
// codeless-error-ok: test double; the case checks that a code in the message text is kept as the cause.
export const fakeCodedLowerError = () => new Error('official_line_control_invalid_level');
export const EXPECTED_CODED_LOWER_RESULT = { ok: false, code: 'official_line_send_log_write_failed', cause: 'official_line_control_invalid_level' };
// codeless-error-ok: test double; the case checks that free text without a code is not carried out.
export const fakeUncodedError = () => new Error('disk full');
export const EXPECTED_UNCODED_RESULT = { ok: false, code: 'official_line_send_log_write_failed' };
