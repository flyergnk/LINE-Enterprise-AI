// Fake data of the approval broker test: a fake send request, fake times and deadline, the expected results and pending rows, fake error codes.
// It holds no real user data. Ported from LineBridge; the SQLite repository cases are not here (the repository is in the database package).
import { FAKE_ACCOUNT_ID, FAKE_DIRECT } from './permissions.js';

/** The injected current time (ms). */
export const FAKE_APPROVAL_NOW = 1_700_000_000_000;
/** The approval deadline (ms). */
export const FAKE_APPROVAL_TIMEOUT_MS = 600_000;
/** The moment of the deadline. */
export const FAKE_APPROVAL_DEADLINE = FAKE_APPROVAL_NOW + FAKE_APPROVAL_TIMEOUT_MS;
/** 1 ms before the deadline. */
export const FAKE_APPROVAL_JUST_BEFORE_DEADLINE = FAKE_APPROVAL_DEADLINE - 1;

export const FAKE_APPROVAL_ITEMS = [{ type: 'text', text: 'Fake text' }];
export const FAKE_APPROVAL_REQUEST = { accountId: FAKE_ACCOUNT_ID, chatType: FAKE_DIRECT.chatType, chatId: FAKE_DIRECT.chatId, action: 'send',
  principalId: 'internal:ui', origin: 'ui', items: FAKE_APPROVAL_ITEMS } as const;

/** The id prefix that newId makes; the first request has the id FAKE_PENDING_ID. */
export const FAKE_PENDING_ID_PREFIX = 'pending-';
export const FAKE_PENDING_ID = 'pending-1';
/** A pending id that does not exist. */
export const FAKE_UNKNOWN_PENDING_ID = 'missing';

/** The pending view that is announced after the create. */
export const FAKE_CREATED_VIEW = { id: FAKE_PENDING_ID, ...FAKE_APPROVAL_REQUEST, createdAt: FAKE_APPROVAL_NOW, expiresAt: FAKE_APPROVAL_DEADLINE };

/** The pending row after the create. The items stay while the row is pending and are cleared by every decision. */
export const FAKE_PENDING_ROW = { pendingId: FAKE_PENDING_ID, accountId: FAKE_ACCOUNT_ID, chatType: FAKE_APPROVAL_REQUEST.chatType,
  chatId: FAKE_APPROVAL_REQUEST.chatId, action: 'send', principalId: 'internal:ui', origin: 'ui', items: FAKE_APPROVAL_ITEMS,
  createdAt: FAKE_APPROVAL_NOW, expiresAt: FAKE_APPROVAL_DEADLINE, state: 'pending', decidedAt: null };
export const FAKE_APPROVED_ROW = { ...FAKE_PENDING_ROW, items: null, state: 'approved', decidedAt: FAKE_APPROVAL_NOW };
export const FAKE_REJECTED_ROW = { ...FAKE_PENDING_ROW, items: null, state: 'rejected', decidedAt: FAKE_APPROVAL_NOW };
export const FAKE_EXPIRED_AT_DEADLINE_ROW = { ...FAKE_PENDING_ROW, items: null, state: 'expired', decidedAt: FAKE_APPROVAL_DEADLINE };
export const FAKE_CANCELLED_ROW = { ...FAKE_PENDING_ROW, items: null, state: 'cancelled', decidedAt: FAKE_APPROVAL_NOW };

export const FAKE_DECISION_OK = { ok: true };
export const FAKE_DECISION_NOT_PENDING = { ok: false, code: 'official_line_approval_not_pending' };
export const FAKE_DECISION_EXPIRED = { ok: false, code: 'official_line_approval_expired' };

export const FAKE_OUTCOME_APPROVED = { outcome: 'approved', id: FAKE_PENDING_ID };
export const FAKE_OUTCOME_REJECTED = { outcome: 'rejected', id: FAKE_PENDING_ID, code: 'official_line_approval_rejected' };
export const FAKE_OUTCOME_EXPIRED = { outcome: 'expired', id: FAKE_PENDING_ID, code: 'official_line_approval_expired' };
export const FAKE_OUTCOME_CANCELLED = { outcome: 'cancelled', id: FAKE_PENDING_ID, code: 'official_line_approval_cancelled' };

/** The code of the fake error when the store write fails. */
export const FAKE_STORE_ERROR_CODE = '23505';
export const FAKE_OUTCOME_STORE_FAILED = { outcome: 'error', code: 'official_line_approval_store_failed', cause: FAKE_STORE_ERROR_CODE };
export const FAKE_DECISION_STORE_FAILED = { ok: false, code: 'official_line_approval_store_failed', cause: FAKE_STORE_ERROR_CODE };
/** The decided event that is announced when a cancel cannot be written. */
export const FAKE_FAILED_DECIDED_EVENTS = [{ id: FAKE_PENDING_ID, state: 'failed' }];

/** A pending row from the earlier run that nobody waits for. */
export const FAKE_ORPHAN_ENTRY = { pendingId: 'old-1', accountId: FAKE_ACCOUNT_ID, chatType: 'group', chatId: 'g1', action: 'send',
  principalId: 'internal:ui', origin: 'ui', items: [], createdAt: FAKE_APPROVAL_NOW - 10, expiresAt: FAKE_APPROVAL_NOW + 10 } as const;
export const FAKE_ORPHAN_IDS = [FAKE_ORPHAN_ENTRY.pendingId];
export const FAKE_ORPHAN_EXPIRED_ROW = { ...FAKE_ORPHAN_ENTRY, items: null, state: 'expired', decidedAt: FAKE_APPROVAL_NOW };

/** The timer id that the never-firing timer double returns. */
export const FAKE_NEVER_TIMER_ID = 0;
/** A store double with a failed write: decide returns false and nothing is pending. */
export const FAKE_DECIDE_NOT_CHANGED = false;
export const FAKE_NO_PENDING_ENTRIES: never[] = [];
/** No pending request is waited for and no created event is announced. */
export const EXPECTED_NO_PENDING: readonly unknown[] = [];
export const EXPECTED_NO_CREATED_EVENTS: readonly unknown[] = [];
