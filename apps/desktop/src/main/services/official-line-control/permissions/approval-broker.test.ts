// Approval component: given requests and decisions, assert the result and the pending rows (in-memory store, fake data only).
// The deadline is the injected current time (data); the timer never fires; no fake clock and no simulated timer callback.
// The events that the broker announces are output data of the component; the test collects them and compares them with the fixtures.
// Ported from LineBridge approval-broker.test.ts. The store is an in-memory double with the same rules as the repository
// (a decision changes only a pending row, one time, and clears items); the SQLite repository case is not ported.
import { describe, expect, it } from 'vitest';
import {
  EXPECTED_NO_CREATED_EVENTS, EXPECTED_NO_PENDING, FAKE_APPROVAL_DEADLINE, FAKE_APPROVAL_JUST_BEFORE_DEADLINE, FAKE_APPROVAL_NOW,
  FAKE_APPROVAL_REQUEST, FAKE_APPROVAL_TIMEOUT_MS, FAKE_APPROVED_ROW, FAKE_CANCELLED_ROW, FAKE_CREATED_VIEW, FAKE_DECIDE_NOT_CHANGED,
  FAKE_DECISION_EXPIRED, FAKE_DECISION_NOT_PENDING, FAKE_DECISION_OK, FAKE_DECISION_STORE_FAILED, FAKE_EXPIRED_AT_DEADLINE_ROW,
  FAKE_FAILED_DECIDED_EVENTS, FAKE_NEVER_TIMER_ID, FAKE_NO_PENDING_ENTRIES, FAKE_ORPHAN_ENTRY, FAKE_ORPHAN_EXPIRED_ROW, FAKE_ORPHAN_IDS,
  FAKE_OUTCOME_APPROVED, FAKE_OUTCOME_CANCELLED, FAKE_OUTCOME_EXPIRED, FAKE_OUTCOME_REJECTED, FAKE_OUTCOME_STORE_FAILED, FAKE_PENDING_ID,
  FAKE_PENDING_ID_PREFIX, FAKE_PENDING_ROW, FAKE_REJECTED_ROW, FAKE_STORE_ERROR_CODE, FAKE_UNKNOWN_PENDING_ID,
} from '../test-fixtures/approval-broker-data.js';
import { fakeCodedError } from '../test-fixtures/errors.js';
import { createApprovalBroker, type ApprovalDecisionState, type ApprovalStore, type ApprovalStoreEntry, type PendingSendView } from './approval-broker.js';

/** The timer that never fires. */
const never = { setTimer: () => FAKE_NEVER_TIMER_ID, clearTimer: () => undefined };

interface FakeRow extends Omit<ApprovalStoreEntry, 'items'> { items: readonly unknown[] | null; state: 'pending' | ApprovalDecisionState; decidedAt: number | null }

/** In-memory store with the rules of the repository: a decision changes only a pending row, one time, and clears items. */
class MemoryStore implements ApprovalStore {
  readonly rows = new Map<string, FakeRow>();

  createPending(entry: ApprovalStoreEntry): Promise<void> {
    this.rows.set(entry.pendingId, { ...entry, state: 'pending', decidedAt: null });
    return Promise.resolve();
  }

  decidePending(pendingId: string, state: ApprovalDecisionState, decidedAt: number): Promise<boolean> {
    const row = this.rows.get(pendingId);
    if (!row || row.state !== 'pending') return Promise.resolve(false);
    this.rows.set(pendingId, { ...row, state, items: null, decidedAt });
    return Promise.resolve(true);
  }

  listPending(): Promise<{ pendingId: string }[]> {
    return Promise.resolve([...this.rows.values()].filter((row) => row.state === 'pending').map((row) => ({ pendingId: row.pendingId })));
  }

  get(pendingId: string): FakeRow | undefined {
    return this.rows.get(pendingId);
  }
}

function setup(clock: { now: number } = { now: FAKE_APPROVAL_NOW }, wrap: (store: MemoryStore) => ApprovalStore = (store) => store) {
  const store = new MemoryStore();
  let next = 0;
  const broker = createApprovalBroker({ store: wrap(store), config: { timeoutMs: FAKE_APPROVAL_TIMEOUT_MS }, now: () => clock.now,
    newId: () => `${FAKE_PENDING_ID_PREFIX}${++next}`, ...never });
  const created: PendingSendView[] = [];
  broker.onPendingSendCreated((view) => created.push(view));
  return { store, broker, created };
}

/** A store whose decision write fails (create and list work as usual). */
function failingDecide(store: MemoryStore): ApprovalStore {
  return {
    createPending: (entry) => store.createPending(entry),
    decidePending: () => Promise.reject(fakeCodedError(FAKE_STORE_ERROR_CODE)),
    listPending: () => store.listPending(),
  };
}

/** Lets the request reach the point where it waits (the create write is asynchronous). */
const waitsNow = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });

describe('approval broker', () => {
  it('creates a pending row, announces it, and resolves approved when approved', async () => {
    const { store, broker, created } = setup();
    const waiting = broker.request(FAKE_APPROVAL_REQUEST, new AbortController().signal);
    await waitsNow();
    expect(created).toEqual([FAKE_CREATED_VIEW]);
    expect(broker.listPending().map((view) => view.id)).toEqual([FAKE_PENDING_ID]);
    expect(store.get(FAKE_PENDING_ID)).toEqual(FAKE_PENDING_ROW);
    expect(await broker.approve(FAKE_PENDING_ID)).toEqual(FAKE_DECISION_OK);
    expect(await waiting).toEqual(FAKE_OUTCOME_APPROVED);
    expect(store.get(FAKE_PENDING_ID)).toEqual(FAKE_APPROVED_ROW);
    expect(broker.listPending()).toEqual(EXPECTED_NO_PENDING);
  });

  it('resolves rejected when rejected, and a second decision is refused', async () => {
    const { store, broker } = setup();
    const waiting = broker.request(FAKE_APPROVAL_REQUEST, new AbortController().signal);
    await waitsNow();
    expect(await broker.reject(FAKE_PENDING_ID)).toEqual(FAKE_DECISION_OK);
    expect(await waiting).toEqual(FAKE_OUTCOME_REJECTED);
    expect(store.get(FAKE_PENDING_ID)).toEqual(FAKE_REJECTED_ROW);
    expect(await broker.approve(FAKE_PENDING_ID)).toEqual(FAKE_DECISION_NOT_PENDING);
    expect(store.get(FAKE_PENDING_ID)).toEqual(FAKE_REJECTED_ROW);
  });

  it('expires instead of approving once the time limit has passed, and it can no longer be approved', async () => {
    const clock = { now: FAKE_APPROVAL_NOW };
    const { store, broker } = setup(clock);
    const waiting = broker.request(FAKE_APPROVAL_REQUEST, new AbortController().signal);
    await waitsNow();
    clock.now = FAKE_APPROVAL_DEADLINE;
    expect(await broker.approve(FAKE_PENDING_ID)).toEqual(FAKE_DECISION_EXPIRED);
    expect(await waiting).toEqual(FAKE_OUTCOME_EXPIRED);
    expect(store.get(FAKE_PENDING_ID)).toEqual(FAKE_EXPIRED_AT_DEADLINE_ROW);
    expect(await broker.approve(FAKE_PENDING_ID)).toEqual(FAKE_DECISION_NOT_PENDING);
  });

  it('approves just before the time limit', async () => {
    const clock = { now: FAKE_APPROVAL_NOW };
    const { broker } = setup(clock);
    const waiting = broker.request(FAKE_APPROVAL_REQUEST, new AbortController().signal);
    await waitsNow();
    clock.now = FAKE_APPROVAL_JUST_BEFORE_DEADLINE;
    expect(await broker.approve(FAKE_PENDING_ID)).toEqual(FAKE_DECISION_OK);
    expect(await waiting).toEqual(FAKE_OUTCOME_APPROVED);
  });

  it('treats an already dropped connection as cancelled, stores it as cancelled, and never announces it', async () => {
    const { store, broker, created } = setup();
    const controller = new AbortController();
    controller.abort();
    expect(await broker.request(FAKE_APPROVAL_REQUEST, controller.signal)).toEqual(FAKE_OUTCOME_CANCELLED);
    expect(store.get(FAKE_PENDING_ID)).toEqual(FAKE_CANCELLED_ROW);
    expect(created).toEqual(EXPECTED_NO_CREATED_EVENTS);
    expect(await broker.approve(FAKE_PENDING_ID)).toEqual(FAKE_DECISION_NOT_PENDING);
  });

  it('treats a connection dropped while waiting as cancelled', async () => {
    const { store, broker } = setup();
    const controller = new AbortController();
    const waiting = broker.request(FAKE_APPROVAL_REQUEST, controller.signal);
    await waitsNow();
    controller.abort();
    expect(await waiting).toEqual(FAKE_OUTCOME_CANCELLED);
    expect(store.get(FAKE_PENDING_ID)).toEqual(FAKE_CANCELLED_ROW);
  });

  it('ends the wait with the lower code when a cancel cannot be written, announces it as failed, and refuses a later approval', async () => {
    const { store, broker } = setup({ now: FAKE_APPROVAL_NOW }, failingDecide);
    const decided: unknown[] = [];
    broker.onPendingSendDecided((event) => decided.push(event));
    const controller = new AbortController();
    const waiting = broker.request(FAKE_APPROVAL_REQUEST, controller.signal);
    await waitsNow();
    controller.abort();
    expect(await waiting).toEqual(FAKE_OUTCOME_STORE_FAILED);
    expect(decided).toEqual(FAKE_FAILED_DECIDED_EVENTS);
    expect(await broker.approve(FAKE_PENDING_ID)).toEqual(FAKE_DECISION_NOT_PENDING);
    expect(broker.listPending()).toEqual(EXPECTED_NO_PENDING);
    expect(store.get(FAKE_PENDING_ID)).toEqual(FAKE_PENDING_ROW);
  });

  it('ends the wait when an approval cannot be written', async () => {
    const { broker } = setup({ now: FAKE_APPROVAL_NOW }, failingDecide);
    const waiting = broker.request(FAKE_APPROVAL_REQUEST, new AbortController().signal);
    await waitsNow();
    expect(await broker.approve(FAKE_PENDING_ID)).toEqual(FAKE_DECISION_STORE_FAILED);
    expect(await waiting).toEqual(FAKE_OUTCOME_STORE_FAILED);
  });

  it('refuses to decide an unknown id', async () => {
    expect(await setup().broker.reject(FAKE_UNKNOWN_PENDING_ID)).toEqual(FAKE_DECISION_NOT_PENDING);
  });

  it('expires pending rows left from an earlier run that nobody waits for', async () => {
    const { store, broker } = setup();
    await store.createPending(FAKE_ORPHAN_ENTRY);
    void broker.request(FAKE_APPROVAL_REQUEST, new AbortController().signal);
    await waitsNow();
    expect(await broker.expireOrphans()).toEqual(FAKE_ORPHAN_IDS);
    expect(store.get(FAKE_ORPHAN_ENTRY.pendingId)).toEqual(FAKE_ORPHAN_EXPIRED_ROW);
    expect(store.get(FAKE_PENDING_ID)).toEqual(FAKE_PENDING_ROW);
  });

  it('reports a failed write without waiting', async () => {
    const broker = createApprovalBroker({
      store: { createPending: () => Promise.reject(fakeCodedError(FAKE_STORE_ERROR_CODE)), decidePending: () => Promise.resolve(FAKE_DECIDE_NOT_CHANGED),
        listPending: () => Promise.resolve(FAKE_NO_PENDING_ENTRIES) },
      config: { timeoutMs: FAKE_APPROVAL_TIMEOUT_MS },
      ...never,
    });
    expect(await broker.request(FAKE_APPROVAL_REQUEST, new AbortController().signal)).toEqual(FAKE_OUTCOME_STORE_FAILED);
  });
});
