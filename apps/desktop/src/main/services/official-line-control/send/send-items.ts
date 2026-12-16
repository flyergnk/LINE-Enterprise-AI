// Dispatcher of the official LINE send flow (official-line-control.md, Send). It composes the components in a fixed order; it holds no state
// between calls. Order for one call:
//   front part (shared with find: rate limit, chat type, stored chat, title, account verification, Agent chat; the last two give every item `denied`)
//   -> permission decision (send): hidden/read/stop switch -> every item `denied`
//   -> same-name expectation check (a chat that cannot be told apart gives every item `denied` before any approval)
//   -> approval at level confirm (the pending row keeps the items for the UI) -> abort check
//   -> single FIFO send queue (1 to 5 s gap) -> for each item: call deadline, file check, expectation and mention plan,
//      then, inside the UIA lock: call deadline -> account verified -> no Agent in the chat -> permission recheck -> environment check ->
//      foreground capture -> find and open the chat (backgroundOnly) -> state check ->
//      send steps (text or media) -> foreground restore -> one send log row for the item.
// Lock order: the queue slot is taken first and the UIA lock second, inside one item. The find flow takes only the UIA lock. There is no
// cycle, so there is no deadlock, and two operations never drive the client at the same time (one lock object, shared by find and send).
// An item that has started runs to its end with a signal that never aborts. A client disconnect only stops the items that have not started.
// A failed or unknown item stops the rest (`skipped`). A same-name target takes one item per call.
// Port of createSendToTargetTool and sendOne of LineBridge src/main/mcp/tools/uia/send-to-target.ts with the checks of this project.
// Differences from the LineBridge original: no `queued` log row (one row per item with the final status); the stores are asynchronous;
// the log row of an item is written when the item ends; a failed write of a log row stops the items that have not started and the call returns
// the real results of every item; a database error while the mention candidates are read fails the item (nothing is sent) instead of sending plain text.
import type { ChatWindowFinder, EnvironmentChecker, FileDialogSender, ImagePaster, ResultChecker, SendAction, StateChecker } from '../../official-line-uia/index.js';
import { buildChatContentExpectation, type FindExpectationConfig, type FindExpectationStore } from '../find/find-expectation.js';
import { planMentions, type MentionCandidate } from '../mentions/mentions.js';
import type { ApprovalBroker } from '../permissions/approval-broker.js';
import { decidePermission, isUnattendedJobPrincipal, type PermissionErrorCode, type PermissionPolicyConfig, type PermissionStore } from '../permissions/policy.js';
import { runWithOperationFrame, type OperationFrameHooks } from '../system/operation-frame.js';
import type { SendFileCheckResult } from '../system/send-file-check.js';
import { approvalLogState, type SendLogItemKind, type SendLogStatus, type SendLogger } from '../system/send-log.js';
import type { SendExpectationHandle, SendExpectations } from '../system/send-expectations.js';
import type { SendQueue } from '../system/send-queue.js';
import type { UiaLock } from '../system/uia-lock.js';
import { checkTargetFront, type TargetFrontStore } from '../target/front-checks.js';
import type { OfficialLineChatType, OfficialLineOrigin } from '../types.js';
import { sendMedia, sendText, type SendStepResult } from './send-steps.js';

/**
 * Error codes that this dispatcher makes itself. Lower codes (`environment_check_*`, `chat_window_*`, `state_check_*`, `send_action_*`,
 * `clipboard_*`, `file_dialog_*`, `result_check_*`, permission, approval, file check and log codes) pass through unchanged.
 * - `official_line_send_queue_skipped`: an earlier item was not sent (or the log could not be written), so this item did not start.
 * - `official_line_same_name_single_item`: the chat has same-name chats; the first item was sent and the rest did not start. Call again for them.
 * - `official_line_cancelled`: the call was cancelled (the client disconnected) before the item started; `cause` can name the lock code.
 * - `official_line_send_prepare_failed`: a database read before the item failed; nothing was sent. `cause` has the code of the error.
 * - `official_line_send_item_error`: the work of an item that had started threw an error; the item is `unknown` and must not be sent again.
 * - `official_line_mention_candidates_failed`: the member list for the mentions could not be read; nothing was sent.
 * - `official_line_send_expectation_failed`: the send mark of the item could not be written; nothing was sent. `cause` has the code of the error.
 */
export const SEND_ITEMS_ERROR_CODES = ['official_line_send_queue_skipped', 'official_line_same_name_single_item', 'official_line_cancelled',
  'official_line_send_prepare_failed', 'official_line_send_item_error', 'official_line_mention_candidates_failed', 'official_line_send_expectation_failed',
  /** The call ran for `callDeadlineMs` before the item could start; the item did not start. */
  'official_line_call_deadline'] as const;
export type SendItemsErrorCode = typeof SEND_ITEMS_ERROR_CODES[number];

export type SendItemInput = { type: 'text'; text: string } | { type: 'file'; path: string };

/** What the dispatcher reads from the database (OfficialLineControlRepository satisfies it). */
export interface SendItemsStore extends TargetFrontStore, PermissionStore, FindExpectationStore {
  listMentionCandidates(accountId: string, chatType: string, chatId: string): Promise<{ members: readonly MentionCandidate[]; selfMid: string | null }>;
}

export interface SendItemsConfig {
  expectation: FindExpectationConfig;
  permission: PermissionPolicyConfig;
  /** No item starts when the call has run this long (ms). The transport limit of the tool is above it. */
  callDeadlineMs: number;
}

export interface SendItemsDeps extends OperationFrameHooks {
  store: SendItemsStore;
  isAccountVerified(accountId: string): Promise<boolean>;
  /** One limiter for the whole module: find and send count against the same window. */
  rateLimiter: { tryAcquire(): boolean };
  lock: UiaLock;
  queue: SendQueue;
  approval: Pick<ApprovalBroker, 'request'>;
  logger: SendLogger;
  newCallId(): string;
  /** The file check (no LINE access). It runs before the chat is opened. */
  inspectFile(path: string): SendFileCheckResult;
  /** Clock in ms (default Date.now); the test replaces it. */
  now?(): number;
  /** The permission recheck inside the UIA lock before each item (createSendRecheck). */
  recheck(target: { accountId: string; chatType: string; chatId: string }, approved: boolean): Promise<PermissionErrorCode | null>;
  environment: EnvironmentChecker;
  finder: ChatWindowFinder;
  stateChecker: StateChecker;
  sendAction: SendAction;
  resultChecker: ResultChecker;
  imagePaster: ImagePaster;
  fileSender: FileDialogSender;
  config: SendItemsConfig;
  /** Diagnostic hook for each item that ends `failed` or `unknown`: kind, state, code and cause only. It never gets a title, a path or a text. */
  onItemFailure?(info: { index: number; kind: SendLogItemKind; state: 'failed' | 'unknown'; code: string; cause?: string }): void;
  /**
   * The send mark (system/send-expectations.ts): the dispatcher registers each item right before its UIA action and settles it with the result.
   * The send log row of the item carries the registered send id. Without it no mark is made.
   */
  expectations?: SendExpectations;
}

export interface SendItemsRequest {
  chatType: string;
  chatId: string;
  title: string;
  items: readonly SendItemInput[];
  origin: OfficialLineOrigin;
  /** The principal of the caller (stored in the send log and the approval row). */
  principalId: string;
  /** The Agent job that called the tool (an internal job); stored with the send mark. */
  jobId?: string;
}

/** The result of one item, in item order. */
export interface SendItemOutcome { index: number; state: SendLogStatus; code?: string; cause?: string }

/**
 * `ok: false` without `results`: the call stopped before any item (front part, permission read failed, same-name check).
 * `ok: false` with `results`: the send log could not be written; `results` keeps the real result of every item (a sent item must not be sent again).
 */
export type SendItemsResult =
  | { ok: true; results: SendItemOutcome[] }
  | { ok: false; code: string; cause?: string; results?: SendItemOutcome[] };

/** The state of one item before the final result is made. */
interface ItemDetail extends SendStepResult { kind: SendLogItemKind; notStarted?: boolean; sendId?: string }

function codeOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(code)) return code;
  const message = error instanceof Error ? error.message : undefined;
  return message !== undefined && /^[a-z][a-z0-9_]{0,63}$/.test(message) ? message : undefined;
}

async function safely<T>(action: () => Promise<T>, fallback: T): Promise<T> {
  try { return await action(); } catch { return fallback; }
}

export async function sendItems(deps: SendItemsDeps, request: SendItemsRequest, signal: AbortSignal): Promise<SendItemsResult> {
  const startedAt = (deps.now ?? Date.now)();
  const now = deps.now ?? Date.now;
  const front = await checkTargetFront(deps, request);
  // Call-level refusals (rate limit, chat type, no Primary Admin, chat not stored, title mismatch) have no account and chat type: no item result.
  if (!front.ok && (front.accountId === undefined || front.chatType === undefined)) return { ok: false, code: front.code };
  const accountId = front.accountId as string;
  const chatType = front.chatType as OfficialLineChatType;
  const { chatId, title, items } = request;
  const target = { chatType, chatId };
  const callId = deps.newCallId();
  const logState: { failure: { cause?: string } | null } = { failure: null };
  const logged = new Set<number>();
  const kindOf = (item: SendItemInput): SendLogItemKind => (item.type === 'text' ? 'text' : 'file');

  const log = async (index: number, kind: SendLogItemKind, status: SendLogStatus, error: { code: string; cause?: string } | null,
    sendId?: string): Promise<boolean> => {
    const written = await deps.logger.record({ callId, itemIndex: index, accountId, chatType, chatId, action: 'send', itemKind: kind, status,
      error: error ? { code: error.code, ...(error.cause ? { lowerCode: error.cause } : {}) } : null,
      principalId: request.principalId, origin: request.origin, targetMessageId: null, ...(sendId ? { sendId } : {}) });
    logged.add(index);
    if (!written.ok && logState.failure === null) logState.failure = written.cause ? { cause: written.cause } : {};
    return written.ok;
  };
  /** The result when the log wrote every row, or the log failure with the real results. */
  const finish = (results: SendItemOutcome[]): SendItemsResult => {
    const failure = logState.failure;
    if (failure === null) return { ok: true, results };
    return { ok: false, code: 'official_line_send_log_write_failed', ...(failure.cause ? { cause: failure.cause } : {}), results };
  };
  /** Every item gets the same state; each result is logged. */
  const allItems = async (status: SendLogStatus, code: string, cause?: string): Promise<SendItemsResult> => {
    const results = items.map((_item, index): SendItemOutcome => ({ index, state: status, code, ...(cause ? { cause } : {}) }));
    for (const [index, item] of items.entries()) {
      await log(index, kindOf(item), status, { code, ...(cause ? { cause } : {}) });
      // The operational audit covers every failed or unknown item, also when the whole call ends in one state.
      if (status === 'failed' || status === 'unknown') deps.onItemFailure?.({ index, kind: kindOf(item), state: status, code, ...(cause ? { cause } : {}) });
    }
    return finish(results);
  };

  // The chat is known and stored but the account is not verified or the chat has an Agent: each item is refused with a result and a log row.
  if (!front.ok) return allItems('denied', front.code);

  let decision: ReturnType<typeof decidePermission>;
  try {
    decision = decidePermission({
      level: await deps.store.getLevel(accountId, chatType, chatId), defaultLevel: await deps.store.getDefaultLevel(),
      action: 'send', chatType, sendStopped: await deps.store.isSendStopped(),
    }, deps.config.permission);
  } catch (error) {
    // A failed database read: nothing was sent. Every item is failed with a log row.
    const cause = codeOf(error);
    return allItems('failed', 'official_line_send_prepare_failed', cause);
  }
  if (decision.outcome === 'deny') return allItems('denied', decision.code);

  // A chat that cannot be told apart from its same-name chats is refused before an approval row exists.
  if (await buildChatContentExpectation(deps.store, accountId, title, target, deps.config.expectation) === null) {
    return allItems('denied', 'official_line_target_not_found');
  }

  let approved = false;
  if (decision.outcome === 'needs_approval' && isUnattendedJobPrincipal(request.principalId)) {
    // Nobody is present to approve a schedule job or a task job: no card, no wait. The post-queue recheck gives the same code.
    return allItems('denied', 'official_line_permission_approval_required');
  }
  if (decision.outcome === 'needs_approval') {
    const outcome = await deps.approval.request({ accountId, chatType, chatId, action: 'send', principalId: request.principalId, origin: request.origin,
      items: request.items }, signal);
    if (outcome.outcome !== 'approved') {
      const verdict = approvalLogState(outcome.outcome, outcome.code);
      const cause = outcome.outcome === 'error' ? outcome.cause : undefined;
      // A decision that is not an approval always has a log state (approvalLogState returns null only for approved).
      return verdict ? allItems(verdict.state, verdict.error, cause) : { ok: false, code: 'official_line_permission_denied' };
    }
    approved = true;
  }
  // A call that was cancelled after the approval sends nothing.
  if (signal.aborted) return allItems('skipped', 'official_line_cancelled');

  // `stop` ends the items that have not started: the client disconnected, a same-name item ran, or the send log failed.
  const stop = new AbortController();
  const onAbort = (): void => { stop.abort(); };
  signal.addEventListener('abort', onAbort, { once: true });
  const details: (ItemDetail | null)[] = items.map(() => null);
  const sameName: { after: number | null } = { after: null };
  const deadline = { hit: false };
  /** True once the call has run for `callDeadlineMs`: no item starts after that. The flag stays set for the later items. */
  const deadlineReached = (): boolean => {
    if (!deadline.hit && now() - startedAt >= deps.config.callDeadlineMs) deadline.hit = true;
    return deadline.hit;
  };

  /** The UIA work of one item. It runs inside the lock with a signal that never aborts: a started item ends by itself. */
  const drive = async (item: SendItemInput, kind: SendLogItemKind, expectation: NonNullable<Awaited<ReturnType<typeof buildChatContentExpectation>>>,
    file: { media: 'image' | 'file'; path: string } | null, plan: ReturnType<typeof planMentions> | undefined): Promise<ItemDetail> => {
    const itemSignal = new AbortController().signal;
    // The first steps inside the lock, in this order: call deadline, account verified, no Agent in the chat, permission recheck.
    // The lock wait can be long, so each of them is read again at the moment of sending.
    if (deadlineReached()) return { kind, state: 'failed', code: 'official_line_call_deadline', notStarted: true };
    try {
      if (!await deps.isAccountVerified(accountId)) return { kind, state: 'failed', code: 'official_line_account_unverified' };
      if (await deps.store.isAgentChat(accountId, chatType, chatId)) return { kind, state: 'failed', code: 'official_line_target_has_agent' };
      const denied = await deps.recheck({ accountId, chatType, chatId }, approved);
      if (denied !== null) return { kind, state: 'failed', code: denied };
    } catch (error) {
      const cause = codeOf(error);
      return { kind, state: 'failed', code: 'official_line_send_prepare_failed', ...(cause ? { cause } : {}) };
    }
    // The operation frame shows from here (the guards passed) to the end of the item, on every exit.
    return runWithOperationFrame(deps, async (): Promise<ItemDetail> => {
      const env = await deps.environment.check(itemSignal);
      if (!env.ok) return { kind, state: 'failed', code: env.code, ...(env.cause === undefined ? {} : { cause: env.cause }) };
      const previous = await safely(() => deps.sendAction.captureForeground(itemSignal), null);
      let mark: SendExpectationHandle | undefined;
      try {
        const opened = await deps.finder.find(title, itemSignal, expectation, { backgroundOnly: true });
        if (!opened.ok) return { kind, state: 'failed', code: opened.code, ...(opened.cause === undefined ? {} : { cause: opened.cause }) };
        // The chat was opened with a content check: another chat has the same name.
        const same = opened.contentVerified === true;
        const state = await deps.stateChecker.check(title, itemSignal, chatType);
        if (!state.ok) return { kind, state: 'failed', code: state.code, ...(state.cause === undefined ? {} : { cause: state.cause }), sameName: same };
        const ports = { sendAction: deps.sendAction, resultChecker: deps.resultChecker, imagePaster: deps.imagePaster, fileSender: deps.fileSender };
        // The send mark: registered right before the UIA action. A text is kept as its hash only (the text after the mention expansion).
        if (deps.expectations && (item.type === 'text' || file)) {
          try {
            mark = await deps.expectations.register({ accountId, chatType, chatId, kind: item.type === 'text' ? 'text' : file!.media,
              ...(item.type === 'text' ? { text: plan && plan.mentions.length > 0 ? plan.messageText : item.text } : {}),
              jobId: request.jobId ?? null, principalId: request.principalId, origin: request.origin });
          } catch (error) {
            // No mark, no send: nothing was sent yet.
            const cause = codeOf(error);
            return { kind, state: 'failed', code: 'official_line_send_expectation_failed', ...(cause ? { cause } : {}), sameName: same };
          }
        }
        const result = item.type === 'text' ? await sendText(ports, title, item.text, itemSignal, plan, chatType)
          : file ? await sendMedia(ports, title, file.media, file.path, itemSignal, chatType) : { state: 'failed' as const, code: 'official_line_send_file_invalid' };
        await mark?.settle(result.state);
        return { kind, ...result, sameName: same, ...(mark ? { sendId: mark.sendId } : {}) };
      } catch (error) {
        // The item had started: it may have been sent, so it is unknown and is never sent again.
        await mark?.settle('unknown');
        const cause = codeOf(error);
        return { kind, state: 'unknown', code: 'official_line_send_item_error', ...(cause ? { cause } : {}), ...(mark ? { sendId: mark.sendId } : {}) };
      } finally {
        if (previous !== null) await safely(async () => { await deps.sendAction.restoreForeground(previous, itemSignal); }, undefined);
      }
    });
  };

  /** One item: deadline -> file check -> expectation and mention plan -> UIA lock (guards inside). The steps before the lock do not touch LINE. */
  const sendOne = async (item: SendItemInput): Promise<ItemDetail> => {
    let kind = kindOf(item);
    let prepared: { expectation: NonNullable<Awaited<ReturnType<typeof buildChatContentExpectation>>>; file: { media: 'image' | 'file'; path: string } | null;
      plan: ReturnType<typeof planMentions> | undefined };
    if (deadlineReached()) return { kind, state: 'failed', code: 'official_line_call_deadline', notStarted: true };
    try {
      let file: { media: 'image' | 'file'; path: string } | null = null;
      if (item.type === 'file') {
        const inspected = deps.inspectFile(item.path);
        if (!inspected.ok) return { kind, state: 'failed', code: inspected.code };
        file = { media: inspected.media, path: inspected.path };
        kind = inspected.media;
      }
      // The data is read again at the moment of sending: the database can change while the item waits in the queue.
      const expectation = await buildChatContentExpectation(deps.store, accountId, title, target, deps.config.expectation);
      if (expectation === null) return { kind, state: 'failed', code: 'official_line_target_not_found' };
      let plan: ReturnType<typeof planMentions> | undefined;
      if (item.type === 'text' && item.text.includes('@')) {
        try {
          const candidates = await deps.store.listMentionCandidates(accountId, chatType, chatId);
          plan = planMentions(item.text, candidates.members, candidates.selfMid, chatType);
        } catch (error) {
          const cause = codeOf(error);
          return { kind, state: 'failed', code: 'official_line_mention_candidates_failed', ...(cause ? { cause } : {}) };
        }
      }
      prepared = { expectation, file, plan };
    } catch (error) {
      const cause = codeOf(error);
      return { kind, state: 'failed', code: 'official_line_send_prepare_failed', ...(cause ? { cause } : {}) };
    }
    const locked = await deps.lock.runExclusive(() => drive(item, kind, prepared.expectation, prepared.file, prepared.plan), stop.signal);
    // The call stopped while the item waited for the lock: the item did not start.
    if (!locked.ok) return { kind, state: 'failed', code: 'official_line_cancelled', cause: locked.code, notStarted: true };
    return locked.value;
  };

  let states: Awaited<ReturnType<SendQueue['run']>>;
  try {
    states = await deps.queue.run(items, async (item, index) => {
      const detail = await sendOne(item);
      details[index] = detail;
      if (detail.sameName) { sameName.after = index; stop.abort(); }
      if (!detail.notStarted) {
        const written = await log(index, detail.kind, detail.state, detail.code ? { code: detail.code, ...(detail.cause ? { cause: detail.cause } : {}) } : null,
          detail.sendId);
        if (!written) stop.abort();
        if (detail.state !== 'sent' && detail.code) {
          deps.onItemFailure?.({ index, kind: detail.kind, state: detail.state, code: detail.code, ...(detail.cause ? { cause: detail.cause } : {}) });
        }
      }
      return detail.state;
    }, stop.signal);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }

  const sameNameStopped = (index: number): boolean => sameName.after !== null && index > sameName.after && details[sameName.after]?.state === 'sent';
  const results: SendItemOutcome[] = [];
  for (const [index, item] of items.entries()) {
    const detail = details[index];
    if (detail && !detail.notStarted && states[index] !== 'skipped') {
      results.push({ index, state: detail.state, ...(detail.code ? { code: detail.code } : {}), ...(detail.cause ? { cause: detail.cause } : {}) });
      continue;
    }
    // The item did not start. A not-started item keeps its own code (cancelled while it waited for the lock: the lock code is the cause;
    // the call deadline). Otherwise the skip code names the reason.
    const code = detail?.notStarted ? (detail.code ?? 'official_line_cancelled')
      : deadline.hit ? 'official_line_call_deadline'
      : signal.aborted && sameName.after === null ? 'official_line_cancelled'
      : sameNameStopped(index) ? 'official_line_same_name_single_item' : 'official_line_send_queue_skipped';
    const cause = detail?.notStarted ? detail.cause : undefined;
    results.push({ index, state: 'skipped', code, ...(cause ? { cause } : {}) });
    if (!logged.has(index)) await log(index, detail?.kind ?? kindOf(item), 'skipped', { code, ...(cause ? { cause } : {}) });
  }
  return finish(results);
}
