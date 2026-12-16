// Send log component: writes one row per item of a tool call; the log only takes new rows (migration 188).
// It depends only on the write interface of the store (SendLogStore), never on the repository class.
// A row has no message text, no file name and no path. The error code is 'code' or 'code:lower_code' (the code of the layer below).
// Lower codes can chain ('code:lower:lower'), at most four lower codes; lowerCode can already hold a chain.
// A failed write returns a code and never throws: a failed log must not stop the send flow half way (the caller decides what to log).
// Differences from the LineBridge original: one row per item with sendId, callId and itemIndex (no queued row, so no requestedAt
// link); the store is asynchronous; the row carries principal, origin and, for a delete, the id of the target message.
import type { OfficialLineChatType, OfficialLineOrigin, OfficialLineWriteAction } from '../types.js';

/**
 * Error codes of the send log component.
 * - `official_line_send_log_write_failed`: the write to the database failed (the result of record).
 * - `official_line_send_log_invalid_code`: stored as the error code of a row whose outer code does not match the database CHECK.
 *   The row is still written with its real status.
 */
export const SEND_LOG_ERROR_CODES = ['official_line_send_log_write_failed', 'official_line_send_log_invalid_code'] as const;
export type SendLogErrorCode = typeof SEND_LOG_ERROR_CODES[number];

/** Pattern of the outer error code (the same as the database CHECK of official_line_sends.error_code). */
export const SEND_LOG_OUTER_CODE_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
/** Pattern of one lower code segment (the same as the database CHECK). */
export const SEND_LOG_LOWER_CODE_PATTERN = /^[A-Za-z0-9_]{1,64}$/;
/** The most lower code segments that a row keeps (the database CHECK allows four). */
export const SEND_LOG_MAX_LOWER_CODES = 4;
/** Stored in place of a lower code segment that does not match the pattern. */
export const SEND_LOG_INVALID_LOWER_CODE = 'invalid_code';

export const SEND_LOG_ITEM_KINDS = ['text', 'image', 'file', 'delete'] as const;
export type SendLogItemKind = typeof SEND_LOG_ITEM_KINDS[number];
export const SEND_LOG_STATUSES = ['sent', 'failed', 'unknown', 'denied', 'rejected', 'expired', 'skipped'] as const;
export type SendLogStatus = typeof SEND_LOG_STATUSES[number];

/** What the dispatcher gives for one item. There is no field for message text, file name or path. */
export interface SendLogInput {
  callId: string;
  itemIndex: number;
  accountId: string;
  chatType: OfficialLineChatType;
  chatId: string;
  action: OfficialLineWriteAction;
  itemKind: SendLogItemKind;
  status: SendLogStatus;
  /** The error of the item: its code and, when there is one, the code of the layer below. Null when there is no error. */
  error: { code: string; lowerCode?: string } | null;
  principalId: string;
  origin: OfficialLineOrigin;
  /** The id of the message that a delete removes (an id is not message content). Null for a send. */
  targetMessageId: string | null;
  /** The send id that the send mark registered before the UIA action (the confirmation row carries it). A new id is made when it is absent. */
  sendId?: string;
}

/** A row as the store writes it (the repository of the database package satisfies the store interface). */
export interface SendLogRow extends Omit<SendLogInput, 'error' | 'sendId'> {
  sendId: string;
  errorCode: string | null;
}

/** The write contract of the send log component. The log has one row per item of a call: the insert returns false (and writes no row) when the same sendId or the same callId + itemIndex already has a row. */
export interface SendLogStore {
  insertSend(row: SendLogRow): Promise<boolean>;
}

/**
 * On failure `cause` is `official_line_send_log_duplicate_item` when the store wrote no row because the same sendId or the same
 * callId + itemIndex already has a row. Otherwise `cause` is the code of the layer below: a code that the store threw (for example official_line_control_invalid_level) or the code of the database error (for example 23514). */
export type SendLogWriteResult = { ok: true; sendId: string } | { ok: false; code: 'official_line_send_log_write_failed'; cause?: string };

/** Pure function: a thrown error -> the code of the layer below. Only a string in code form (lower case, or upper case and digits), never free text (it can hold message content). */
export function causeOf(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  if (/^[a-z][a-z0-9_]*$/.test(error.message)) return error.message;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && /^[A-Z0-9][A-Z0-9_]*$/.test(code) ? code : undefined;
}

/**
 * Pure function: the stored error code of an item, 'code' or 'code:lower_code'. Lower codes can chain ('code:lower:lower'), at most four.
 * The result always agrees with the database CHECK: an outer code that does not match becomes official_line_send_log_invalid_code;
 * lowerCode is split at ':', only the first four segments are kept, and a segment that does not match becomes invalid_code.
 */
export function formatErrorCode(error: SendLogInput['error']): string | null {
  if (!error) return null;
  const outer = SEND_LOG_OUTER_CODE_PATTERN.test(error.code) ? error.code : 'official_line_send_log_invalid_code';
  if (!error.lowerCode) return outer;
  const lower = error.lowerCode.split(':').slice(0, SEND_LOG_MAX_LOWER_CODES)
    .map((segment) => (SEND_LOG_LOWER_CODE_PATTERN.test(segment) ? segment : SEND_LOG_INVALID_LOWER_CODE));
  return [outer, ...lower].join(':');
}

export interface SendLogger {
  /** Writes the row of one item. A new sendId is made for each call. */
  record(entry: SendLogInput): Promise<SendLogWriteResult>;
}

/**
 * Pure function: the result of an approval (spec: a rejection and a timeout are logged too) -> the status and the error code that this item
 * writes into the send log; null when approved (the item goes into the queue next).
 * A cancel (the MCP connection dropped) has no status of its own: it is logged as expired + official_line_approval_cancelled;
 * a failed create of the pending row is logged as failed.
 */
export function approvalLogState(outcome: 'approved' | 'rejected' | 'expired' | 'cancelled' | 'error', code?: string):
  { state: 'rejected' | 'expired' | 'failed'; error: string } | null {
  if (outcome === 'approved') return null;
  if (outcome === 'rejected') return { state: 'rejected', error: code ?? 'official_line_approval_rejected' };
  if (outcome === 'error') return { state: 'failed', error: code ?? 'official_line_approval_store_failed' };
  return { state: 'expired', error: code ?? (outcome === 'cancelled' ? 'official_line_approval_cancelled' : 'official_line_approval_expired') };
}

export function createSendLogger(store: SendLogStore, newId: () => string = () => crypto.randomUUID()): SendLogger {
  return {
    async record(entry) {
      const { error, sendId: given, ...rest } = entry;
      const sendId = given ?? newId();
      try {
        const written = await store.insertSend({ ...rest, sendId, errorCode: formatErrorCode(error) });
        if (!written) return { ok: false, code: 'official_line_send_log_write_failed', cause: 'official_line_send_log_duplicate_item' };
        return { ok: true, sendId };
      } catch (caught) {
        const cause = causeOf(caught);
        return cause ? { ok: false, code: 'official_line_send_log_write_failed', cause } : { ok: false, code: 'official_line_send_log_write_failed' };
      }
    },
  };
}
