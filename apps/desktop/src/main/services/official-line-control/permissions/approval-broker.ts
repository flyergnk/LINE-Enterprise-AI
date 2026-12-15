// Approval component (approval broker; port of LineBridge F5). A send or delete at level confirm creates a pending row and sends the
// pendingCreated event. The call waits until there is a result:
// - approve(id): approved. The caller then puts the items into the send queue.
// - reject(id): rejected. Nothing is sent.
// - No decision within timeoutMs (spec: 600 seconds by default): expired. Nothing is sent.
// - The MCP connection of the waiting call drops (signal aborts): cancelled. The row is stored as 'cancelled' and cannot be approved again.
// It writes no send log and sends nothing: the caller gets the result (the dispatcher combines the log component and the send queue).
// After an application restart nobody waits for the rows that stayed pending. expireOrphans() sets them to expired.
// Differences from the LineBridge original: the store is asynchronous (Promises); the order of effects stays the same. A decision in flight
// blocks a second decision of the same id. The row has account, action, principal and origin. The pending content is cleared by the
// repository when it stores a decision. A cancel is stored as 'cancelled' (migration 188 has this state).
import type { OfficialLineChatType, OfficialLineOrigin, OfficialLineWriteAction } from '../types.js';

/**
 * Error codes of the approval component.
 * - `official_line_approval_rejected`, `official_line_approval_expired`, `official_line_approval_cancelled`: results of the wait (the caller writes them into the send log).
 * - `official_line_approval_store_failed`: the write of the pending row failed (create failed, or the decision could not be written or the row was no longer pending).
 *   A failed decision ends the wait and nothing is sent. The code of the layer below is in cause.
 * - `official_line_approval_not_pending`: the id of approve or reject does not exist, was decided before, or no call waits for it.
 * - An approve after the deadline is stored as expired and returns `official_line_approval_expired`.
 * - `official_line_approval_store_timeout`: a store write did not finish within storeTimeoutMs. It has the result of a failed write, and this code is the cause.
 */
export const APPROVAL_ERROR_CODES = ['official_line_approval_rejected', 'official_line_approval_expired', 'official_line_approval_cancelled',
  'official_line_approval_store_failed', 'official_line_approval_not_pending', 'official_line_approval_store_timeout'] as const;
export type ApprovalErrorCode = typeof APPROVAL_ERROR_CODES[number];

export type ApprovalDecisionState = 'approved' | 'rejected' | 'expired' | 'cancelled';

/** A row that is stored for an approval request (milliseconds since the Unix epoch). */
export interface ApprovalStoreEntry {
  pendingId: string;
  accountId: string;
  chatType: OfficialLineChatType;
  chatId: string;
  action: OfficialLineWriteAction;
  principalId: string;
  origin: OfficialLineOrigin;
  items: readonly unknown[];
  createdAt: number;
  expiresAt: number;
}

/** The read and write contract of the approval component for the pending rows (the repository of the database package satisfies it). */
export interface ApprovalStore {
  createPending(entry: ApprovalStoreEntry): Promise<void>;
  /** Changes a row that is still pending and clears its items in the same statement. False when the row is not pending. */
  decidePending(pendingId: string, state: ApprovalDecisionState, decidedAt: number): Promise<boolean>;
  listPending(): Promise<{ pendingId: string }[]>;
}

export interface ApprovalConfig {
  /** The longest wait for an approval in milliseconds (spec: 600 seconds). */
  timeoutMs: number;
  /** The longest time of one store write in milliseconds (create or decide). Default: DEFAULT_APPROVAL_STORE_TIMEOUT_MS. */
  storeTimeoutMs?: number;
}

/** Default of the approval wait in milliseconds. The assembly point passes the configured value. */
export const DEFAULT_APPROVAL_TIMEOUT_MS = 600_000;
/** Default of the longest time of one store write in milliseconds. */
export const DEFAULT_APPROVAL_STORE_TIMEOUT_MS = 10_000;

export interface ApprovalDeps {
  store: ApprovalStore;
  config: ApprovalConfig;
  now?: () => number;
  newId?: () => string;
  /** Timer (setTimeout by default, unref: the timer does not keep the process alive). */
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/** A pending request for the desktop UI. */
export interface PendingSendView {
  id: string;
  accountId: string;
  chatType: OfficialLineChatType;
  chatId: string;
  action: OfficialLineWriteAction;
  principalId: string;
  origin: OfficialLineOrigin;
  items: unknown;
  createdAt: number;
  expiresAt: number;
}

/**
 * The result of the wait. error: the write of the pending row failed (create, or the decision); nothing is sent and the row cannot be approved again.
 * cause = the code of the layer below (for example 23505), kept only when it looks like a code.
 */
export type ApprovalOutcome =
  | { outcome: 'approved'; id: string }
  | { outcome: 'rejected' | 'expired' | 'cancelled'; id: string; code: ApprovalErrorCode }
  | { outcome: 'error'; code: 'official_line_approval_store_failed'; cause?: string };

/** The result of approve and reject. After the deadline the row is decided as expired and the code is official_line_approval_expired. */
export type ApprovalDecideResult = { ok: true }
  | { ok: false; code: 'official_line_approval_not_pending' | 'official_line_approval_expired' }
  | { ok: false; code: 'official_line_approval_store_failed'; cause?: string };

export interface PendingSendDecided {
  id: string;
  state: ApprovalDecisionState | 'failed';
}

export interface ApprovalRequest {
  accountId: string;
  chatType: OfficialLineChatType;
  chatId: string;
  action: OfficialLineWriteAction;
  principalId: string;
  origin: OfficialLineOrigin;
  /** The content that the UI shows (stored as items of the pending row until the decision). */
  items: readonly unknown[];
}

export interface ApprovalBroker {
  /** Creates the pending row and waits for the result. */
  request(request: ApprovalRequest, signal: AbortSignal): Promise<ApprovalOutcome>;
  approve(id: string): Promise<ApprovalDecideResult>;
  reject(id: string): Promise<ApprovalDecideResult>;
  /** The pending requests that a call waits for now (oldest first). */
  listPending(): PendingSendView[];
  /** Sets the pending rows in the database that no call waits for to expired (call at start). Returns the ids that changed. */
  expireOrphans(): Promise<string[]>;
  /** Subscribes to the event; returns the function that unsubscribes. */
  onPendingSendCreated(listener: (pending: PendingSendView) => void): () => void;
  /** Called when a wait ends (the UI removes the card). failed = the write failed and the wait ended (the row can stay pending; expireOrphans handles it at the next start). */
  onPendingSendDecided(listener: (decided: PendingSendDecided) => void): () => void;
}

interface Waiter {
  view: PendingSendView;
  settle: (outcome: ApprovalOutcome) => void;
  /** True while a decision is being written. A second decision of the same id gets not_pending. */
  deciding: boolean;
}

/** The code of an error from the layer below (only a string that looks like a code; never message content). */
function codeOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(code) ? code : undefined;
}

function defaultSetTimer(callback: () => void, ms: number): unknown {
  const timer = setTimeout(callback, ms);
  timer.unref();
  return timer;
}

export function createApprovalBroker(deps: ApprovalDeps): ApprovalBroker {
  const now = deps.now ?? Date.now;
  const newId = deps.newId ?? (() => crypto.randomUUID());
  const setTimer = deps.setTimer ?? defaultSetTimer;
  const clearTimer = deps.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const waiters = new Map<string, Waiter>();
  const createdListeners = new Set<(pending: PendingSendView) => void>();
  const decidedListeners = new Set<(decided: PendingSendDecided) => void>();
  const storeTimeoutMs = deps.config.storeTimeoutMs ?? DEFAULT_APPROVAL_STORE_TIMEOUT_MS;
  /** Ids of the requests whose create write is in flight. expireOrphans skips them like the ids in `waiters`. */
  const creating = new Set<string>();

  /**
   * Runs one store write against storeTimeoutMs. A write that does not finish in time rejects with official_line_approval_store_timeout.
   * The timer is cleared as soon as the write ends. A late result or a late error of a timed-out write is ignored.
   */
  function bounded<T>(work: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let finished = false;
      const timer = setTimer(() => {
        if (finished) return;
        finished = true;
        const code = 'official_line_approval_store_timeout';
        reject(Object.assign(new Error(code), { code }));
      }, storeTimeoutMs);
      let pending: Promise<T>;
      try { pending = work(); } catch (error) { pending = Promise.reject(error); }
      pending.then((value) => {
        if (finished) return;
        finished = true;
        clearTimer(timer);
        resolve(value);
      }, (error: unknown) => {
        if (finished) return;
        finished = true;
        clearTimer(timer);
        reject(error);
      });
    });
  }

  /** Calls every listener in its own try/catch: a listener that throws changes nothing for the other listeners or the broker. */
  function notify<T>(listeners: Set<(event: T) => void>, event: T): void {
    for (const listener of listeners) {
      try { listener(event); } catch { /* A listener error is ignored. */ }
    }
  }

  /**
   * Decides the waiting row as `state`, tells the waiter and ends the wait.
   * - No call waits for this id, or a decision of it is being written: not_pending, nothing changes.
   * - An approve after the deadline (the timer did not fire yet, for example a blocked event loop): the row is decided as expired.
   * - The write fails or the row in the database is no longer pending: the waiter gets error and the wait ends; the row cannot be approved again.
   */
  async function decide(id: string, state: ApprovalDecisionState, outcome: ApprovalOutcome): Promise<ApprovalDecideResult> {
    const waiter = waiters.get(id);
    if (!waiter || waiter.deciding) return { ok: false, code: 'official_line_approval_not_pending' };
    const at = now();
    if (state === 'approved' && at >= waiter.view.expiresAt) {
      const expired = await decide(id, 'expired', { outcome: 'expired', id, code: 'official_line_approval_expired' });
      return expired.ok ? { ok: false, code: 'official_line_approval_expired' } : expired;
    }
    waiter.deciding = true;
    let changed: boolean;
    let cause: string | undefined;
    try { changed = await bounded(() => deps.store.decidePending(id, state, at)); } catch (error) { changed = false; cause = codeOf(error); }
    if (!changed) {
      const failed = { code: 'official_line_approval_store_failed' as const, cause: cause ?? 'official_line_approval_not_pending' };
      waiter.settle({ outcome: 'error', ...failed });
      // The UI removes the card. The database did not change, so the state is failed and not expired.
      notify(decidedListeners, { id, state: 'failed' });
      return { ok: false, ...failed };
    }
    waiter.settle(outcome);
    notify(decidedListeners, { id, state });
    return { ok: true };
  }

  return {
    async request(request, signal) {
      const id = newId();
      const createdAt = now();
      const expiresAt = createdAt + deps.config.timeoutMs;
      creating.add(id);
      try {
        await bounded(() => deps.store.createPending({ pendingId: id, accountId: request.accountId, chatType: request.chatType, chatId: request.chatId,
          action: request.action, principalId: request.principalId, origin: request.origin, items: request.items, createdAt, expiresAt }));
      } catch (error) {
        creating.delete(id);
        const cause = codeOf(error);
        return { outcome: 'error', code: 'official_line_approval_store_failed', ...(cause ? { cause } : {}) };
      }
      const view: PendingSendView = { id, accountId: request.accountId, chatType: request.chatType, chatId: request.chatId, action: request.action,
        principalId: request.principalId, origin: request.origin, items: request.items, createdAt, expiresAt };
      return new Promise<ApprovalOutcome>((resolve) => {
        const onAbort = (): void => {
          void decide(id, 'cancelled', { outcome: 'cancelled', id, code: 'official_line_approval_cancelled' });
        };
        const timer = setTimer(() => {
          void decide(id, 'expired', { outcome: 'expired', id, code: 'official_line_approval_expired' });
        }, deps.config.timeoutMs);
        creating.delete(id);
        waiters.set(id, {
          view,
          deciding: false,
          settle(outcome) {
            waiters.delete(id);
            clearTimer(timer);
            signal.removeEventListener('abort', onAbort);
            resolve(outcome);
          },
        });
        // Cancelled before the call: decide it at once, send no created event, so no subscriber can approve it.
        if (signal.aborted) { onAbort(); return; }
        signal.addEventListener('abort', onAbort, { once: true });
        notify(createdListeners, view);
      });
    },

    approve(id) {
      return decide(id, 'approved', { outcome: 'approved', id });
    },

    reject(id) {
      return decide(id, 'rejected', { outcome: 'rejected', id, code: 'official_line_approval_rejected' });
    },

    listPending() {
      return [...waiters.values()].map((waiter) => waiter.view).sort((a, b) => a.createdAt - b.createdAt);
    },

    async expireOrphans() {
      const expired: string[] = [];
      for (const row of await deps.store.listPending()) {
        if (waiters.has(row.pendingId) || creating.has(row.pendingId)) continue;
        if (await bounded(() => deps.store.decidePending(row.pendingId, 'expired', now()))) expired.push(row.pendingId);
      }
      return expired;
    },

    onPendingSendCreated(listener) {
      createdListeners.add(listener);
      return () => { createdListeners.delete(listener); };
    },

    onPendingSendDecided(listener) {
      decidedListeners.add(listener);
      return () => { decidedListeners.delete(listener); };
    },
  };
}
