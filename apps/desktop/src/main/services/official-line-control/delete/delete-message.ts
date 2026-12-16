// Dispatcher of the official LINE delete flow (official-line-control.md, Delete). One call deletes one text message of a community for all
// members. It composes the components in a fixed order and holds no state between calls. Order for one call:
//   chat type is `community` (any other type is refused before anything else)
//   -> front part (shared with find and send: rate limit, chat type, stored chat, title, account verification, Agent chat; the last two give `denied`)
//   -> lookup of the target message (chat expectation, message found, text and not recalled, expected Names) -> a refusal is `denied`
//   -> permission decision (action delete): hidden/read/stop switch/chat type -> `denied`
//   -> approval at level confirm (the pending row keeps `{type:'delete', messageId, senderName, text}` for the UI)
//   -> abort check -> single FIFO queue (shared with send) -> UIA lock ->
//      inside the lock: call deadline -> account verified -> no Agent in the chat -> permission recheck -> lookup again ->
//      environment check -> find the chat (searchFirst) -> delete action -> one send log row.
// An item that has started runs to its end with a signal that never aborts. A delete is a one-shot action: no retry, `unknown` is never repeated.
// The message text is used for the comparison and the approval card only: it never goes into a log row, an audit detail or a result.
// Port of createDeleteMessageTool, deleteOne and createDeleteApprovalGate of LineBridge src/main/mcp/tools/uia/delete-message.ts with the checks of
// this project. Differences from the LineBridge original: no `queued` log row (one row with the final status); a refusal of the lookup is `denied`
// with a log row; the guards of the send flow run inside the lock; the environment check runs before the find; a find failure with
// `uia_chat_tab_not_active` continues to the delete action ONLY when the chat has no same-name chat (stricter than LineBridge: on that path the
// content check of the find did not run); a log row holds the message id only after the lookup found the message (earlier rows hold null).
import type { ChatWindowFinder, DeleteAction, EnvironmentChecker } from '../../official-line-uia/index.js';
import type { ApprovalBroker } from '../permissions/approval-broker.js';
import { decidePermission, isUnattendedJobPrincipal, type PermissionErrorCode, type PermissionPolicyConfig, type PermissionStore } from '../permissions/policy.js';
import { runWithOperationFrame, type OperationFrameHooks } from '../system/operation-frame.js';
import { approvalLogState, type SendLogStatus, type SendLogger } from '../system/send-log.js';
import type { SendQueue } from '../system/send-queue.js';
import type { UiaLock } from '../system/uia-lock.js';
import { checkTargetFront, type TargetFrontStore } from '../target/front-checks.js';
import type { OfficialLineOrigin } from '../types.js';
import { lookupDeleteTarget, type DeleteLookupConfig, type DeleteLookupStore, type DeleteTargetInfo } from './delete-lookup.js';

/**
 * Error codes that this dispatcher makes itself. Lower codes (front, lookup, permission, approval, `environment_check_*`, `chat_window_*`,
 * `delete_action_*` and log codes) pass through unchanged; the code of the layer below the delete action is the `cause`.
 * - `official_line_delete_chat_type_unsupported`: the chat is not a community (only a community delete removes the message for all members).
 * - `official_line_delete_prepare_failed`: a database read failed; nothing was deleted. `cause` has the code of the error.
 * - `official_line_delete_item_error`: a step that threw an error. After the delete action started the item is `unknown`; before it, `failed`.
 * - `official_line_cancelled`: the call was cancelled (the client disconnected) before the delete started; `cause` can name the lock code.
 * - `official_line_call_deadline`: the call ran for `callDeadlineMs` before the delete could start; nothing was deleted.
 */
export const DELETE_MESSAGE_ERROR_CODES = ['official_line_delete_chat_type_unsupported', 'official_line_delete_prepare_failed',
  'official_line_delete_item_error', 'official_line_cancelled', 'official_line_call_deadline'] as const;
export type DeleteMessageErrorCode = typeof DELETE_MESSAGE_ERROR_CODES[number];

/** What the dispatcher reads from the database (OfficialLineControlRepository satisfies it). */
export interface DeleteMessageStore extends TargetFrontStore, PermissionStore, DeleteLookupStore {}

export interface DeleteMessageConfig {
  lookup: DeleteLookupConfig;
  permission: PermissionPolicyConfig;
  /** No delete starts when the call has run this long (ms). The transport limit of the tool is above it. */
  callDeadlineMs: number;
}

export interface DeleteMessageDeps extends OperationFrameHooks {
  store: DeleteMessageStore;
  isAccountVerified(accountId: string): Promise<boolean>;
  /** One limiter for the whole module: find, send and delete count against the same window. */
  rateLimiter: { tryAcquire(): boolean };
  lock: UiaLock;
  /** The one queue of the module: send and delete share it. */
  queue: SendQueue;
  approval: Pick<ApprovalBroker, 'request'>;
  logger: SendLogger;
  newCallId(): string;
  /** Clock in ms (default Date.now); the test replaces it. */
  now?(): number;
  /** The permission recheck inside the UIA lock (createSendRecheck with action delete). */
  recheck(target: { accountId: string; chatType: string; chatId: string }, approved: boolean): Promise<PermissionErrorCode | null>;
  environment: EnvironmentChecker;
  finder: ChatWindowFinder;
  deleteAction: DeleteAction;
  config: DeleteMessageConfig;
  /** Diagnostic hook for an item that ends `failed` or `unknown`: state, code and cause only. It never gets a title, a message id or a text. */
  onItemFailure?(info: { state: 'failed' | 'unknown'; code: string; cause?: string }): void;
}

export interface DeleteMessageRequest {
  chatType: string;
  chatId: string;
  title: string;
  messageId: string;
  origin: OfficialLineOrigin;
  /** The principal of the caller (stored in the send log and the approval row). */
  principalId: string;
}

/** The state of the one item of a call. Every state but `sent` has a code. */
export type DeleteOutcome = { state: 'sent' } | { state: Exclude<SendLogStatus, 'sent'>; code: string; cause?: string };

/**
 * `ok: true`: the deletion was confirmed in the official LINE client.
 * `ok: false` with `state`: the item has a result and a send log row (`code` names the failing step, `cause` the code of the layer below).
 * `ok: false` without `state`: the call stopped before the item (chat type, rate limit, no Primary Admin, chat not stored, title mismatch).
 * `ok: false` with `result`: the send log could not be written (`code` is `official_line_send_log_write_failed`); `result` keeps the real state.
 */
export type DeleteMessageResult =
  | { ok: true }
  | { ok: false; code: string; cause?: string; state?: Exclude<SendLogStatus, 'sent'>; result?: DeleteOutcome };

/** Pure function: the find failure came from the main window not being on the Chat tab (the lower code is in `code` or `cause`). */
export function isChatTabInactive(failure: { code: string; cause?: string }): boolean {
  return failure.code === 'uia_chat_tab_not_active' || failure.cause === 'uia_chat_tab_not_active';
}

/** The state of the item before the final result is made. */
type Detail = { state: 'sent' } | { state: 'failed' | 'unknown'; code: string; cause?: string; notStarted?: boolean };

/** Only a string in code form is a cause (a message of an error can hold free text). */
function codeOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(code)) return code;
  const message = error instanceof Error ? error.message : undefined;
  return message !== undefined && /^[a-z][a-z0-9_]{0,63}$/.test(message) ? message : undefined;
}

const withCause = (cause: string | undefined): { cause?: string } => (cause ? { cause } : {});

export async function deleteMessage(deps: DeleteMessageDeps, request: DeleteMessageRequest, signal: AbortSignal): Promise<DeleteMessageResult> {
  if (request.chatType !== 'community') return { ok: false, code: 'official_line_delete_chat_type_unsupported' };
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const front = await checkTargetFront(deps, request);
  // Call-level refusals have no account and chat type: no item result and no log row.
  if (!front.ok && (front.accountId === undefined || front.chatType === undefined)) return { ok: false, code: front.code };
  const accountId = front.accountId as string;
  const chatType = front.chatType as NonNullable<typeof front.chatType>;
  const { chatId, title, messageId } = request;
  const callId = deps.newCallId();
  // The id comes from the caller. A log row holds it only after the lookup found the message in this chat; earlier rows hold null.
  const confirmed: { messageId: string | null } = { messageId: null };

  /** Writes the one log row, then makes the result. A failed write keeps the real state inside the result. */
  const finish = async (outcome: DeleteOutcome): Promise<DeleteMessageResult> => {
    const written = await deps.logger.record({ callId, itemIndex: 0, accountId, chatType, chatId, action: 'delete', itemKind: 'delete', status: outcome.state,
      error: outcome.state === 'sent' ? null : { code: outcome.code, ...(outcome.cause ? { lowerCode: outcome.cause } : {}) },
      principalId: request.principalId, origin: request.origin, targetMessageId: confirmed.messageId });
    if (outcome.state === 'failed' || outcome.state === 'unknown') deps.onItemFailure?.({ state: outcome.state, code: outcome.code, ...withCause(outcome.cause) });
    if (!written.ok) return { ok: false, code: 'official_line_send_log_write_failed', ...withCause(written.cause), result: outcome };
    if (outcome.state === 'sent') return { ok: true };
    return { ok: false, state: outcome.state, code: outcome.code, ...withCause(outcome.cause) };
  };

  // The chat is known and stored but the account is not verified or the chat has an Agent: the item is refused with a result and a log row.
  if (!front.ok) return finish({ state: 'denied', code: front.code });

  // The target message is read before the permission decision and before any approval row: a message that is not there is refused first.
  let looked: Awaited<ReturnType<typeof lookupDeleteTarget>>;
  try {
    looked = await lookupDeleteTarget(deps.store, accountId, { title, chatId, messageId }, deps.config.lookup);
  } catch (error) {
    return finish({ state: 'failed', code: 'official_line_delete_prepare_failed', ...withCause(codeOf(error)) });
  }
  if (!looked.ok) return finish({ state: 'denied', code: looked.code });
  confirmed.messageId = messageId;

  let decision: ReturnType<typeof decidePermission>;
  try {
    decision = decidePermission({
      level: await deps.store.getLevel(accountId, chatType, chatId), defaultLevel: await deps.store.getDefaultLevel(),
      action: 'delete', chatType, sendStopped: await deps.store.isSendStopped(),
    }, deps.config.permission);
  } catch (error) {
    return finish({ state: 'failed', code: 'official_line_delete_prepare_failed', ...withCause(codeOf(error)) });
  }
  if (decision.outcome === 'deny') return finish({ state: 'denied', code: decision.code });

  let approved = false;
  // Nobody is present to approve a schedule job or a task job: no card, no wait.
  if (decision.outcome === 'needs_approval' && isUnattendedJobPrincipal(request.principalId)) return finish({ state: 'denied', code: 'official_line_permission_approval_required' });
  if (decision.outcome === 'needs_approval') {
    // The approval card shows the sender (null for an own message) and the text of the message.
    const outcome = await deps.approval.request({ accountId, chatType, chatId, action: 'delete', principalId: request.principalId, origin: request.origin,
      items: [{ type: 'delete', messageId, senderName: looked.info.own ? null : looked.info.senderName, text: looked.info.text }] }, signal);
    if (outcome.outcome !== 'approved') {
      const verdict = approvalLogState(outcome.outcome, outcome.code);
      const cause = outcome.outcome === 'error' ? outcome.cause : undefined;
      // A decision that is not an approval always has a log state (approvalLogState returns null only for approved).
      return finish(verdict ? { state: verdict.state, code: verdict.error, ...withCause(cause) } : { state: 'denied', code: 'official_line_permission_denied' });
    }
    approved = true;
  }
  // A call that was cancelled after the approval deletes nothing.
  if (signal.aborted) return finish({ state: 'skipped', code: 'official_line_cancelled' });

  const deadlineReached = (): boolean => now() - startedAt >= deps.config.callDeadlineMs;

  /** The UIA work. It runs inside the lock with a signal that never aborts: a started delete ends by itself. */
  const drive = async (): Promise<Detail> => {
    const itemSignal = new AbortController().signal;
    // The first steps inside the lock, in this order: call deadline, account verified, no Agent in the chat, permission recheck, lookup again.
    // The waits (queue, lock) can be long, so each of them is read again at the moment of deleting.
    if (deadlineReached()) return { state: 'failed', code: 'official_line_call_deadline', notStarted: true };
    let info: DeleteTargetInfo;
    try {
      if (!await deps.isAccountVerified(accountId)) return { state: 'failed', code: 'official_line_account_unverified' };
      if (await deps.store.isAgentChat(accountId, chatType, chatId)) return { state: 'failed', code: 'official_line_target_has_agent' };
      const denied = await deps.recheck({ accountId, chatType, chatId }, approved);
      if (denied !== null) return { state: 'failed', code: denied };
      // The database can change during the waits (for example the message was recalled).
      const again = await lookupDeleteTarget(deps.store, accountId, { title, chatId, messageId }, deps.config.lookup);
      if (!again.ok) return { state: 'failed', code: again.code };
      info = again.info;
    } catch (error) {
      return { state: 'failed', code: 'official_line_delete_prepare_failed', ...withCause(codeOf(error)) };
    }
    // The operation frame shows from here (the guards and the lookup passed) to the end of the delete, on every exit.
    return runWithOperationFrame(deps, async (): Promise<Detail> => {
      try {
        const env = await deps.environment.check(itemSignal);
        if (!env.ok) return { state: 'failed', code: env.code, ...withCause(env.cause) };
        const opened = await deps.finder.find(title, itemSignal, info.expectation, { searchFirst: true });
        // The main window is not on the Chat tab: the chat on the right can still be open. The delete action checks the title and the target Name.
        // Only a chat with no same-name chat continues: on this path the content check of the find did not run, and the delete action confirms
        // only the title and the Names. With same-name chats the item is failed with the find code.
        if (!opened.ok && !(isChatTabInactive(opened) && info.expectation.others.length === 0)) {
          return { state: 'failed', code: opened.code, ...withCause(opened.cause) };
        }
      } catch (error) {
        // Nothing was pressed yet: the item is failed, not unknown.
        return { state: 'failed', code: 'official_line_delete_item_error', ...withCause(codeOf(error)) };
      }
      try {
        const deleted = await deps.deleteAction.deleteMessage(title, chatType, info.names, info.neighbors, info.own, info.text, itemSignal);
        if (deleted.ok) return { state: 'sent' };
        return { state: deleted.code === 'delete_action_unknown' ? 'unknown' : 'failed', code: deleted.code, cause: deleted.cause };
      } catch (error) {
        // The delete action had started: the message may be deleted, so the item is unknown and is never repeated.
        return { state: 'unknown', code: 'official_line_delete_item_error', ...withCause(codeOf(error)) };
      }
    });
  };

  // The default is the result when the queue function throws before it sets a detail: the state is not known.
  const run: { detail: Detail } = { detail: { state: 'unknown', code: 'official_line_delete_item_error' } };
  const states = await deps.queue.run([0], async () => {
    if (deadlineReached()) {
      run.detail = { state: 'failed', code: 'official_line_call_deadline', notStarted: true };
      return 'failed';
    }
    const locked = await deps.lock.runExclusive(drive, signal);
    // The call stopped while the item waited for the lock: the delete did not start.
    run.detail = locked.ok ? locked.value : { state: 'failed', code: 'official_line_cancelled', cause: locked.code, notStarted: true };
    return run.detail.state;
  }, signal);

  // The queue skipped the item (the call was cancelled while it waited): the delete did not start.
  if (states[0] === 'skipped') return finish({ state: 'skipped', code: 'official_line_cancelled' });
  const detail = run.detail;
  if (detail.state !== 'sent' && detail.notStarted) return finish({ state: 'skipped', code: detail.code, ...withCause(detail.cause) });
  return finish(detail.state === 'sent' ? { state: 'sent' } : { state: detail.state, code: detail.code, ...withCause(detail.cause) });
}
