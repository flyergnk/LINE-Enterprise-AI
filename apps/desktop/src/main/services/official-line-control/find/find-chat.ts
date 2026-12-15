// Dispatcher of the official LINE find flow (official-line-control.md, Find). It composes the components; it holds no state.
// Order: front part shared with the send flow (target/front-checks.ts: rate limit, chat type, stored chat, title check, account verification,
// Agent-chat check) -> permission (find) -> UIA lock ->
// environment check -> locate and open the chat (official-line-uia) -> result.
// The lower code of a failed step is kept as `cause`; the code of this flow is never replaced by a general code.
// The UIA steps run outside any database transaction (the caller starts no transaction around `findChat`).
// Port of LineBridge find_chat_window (src/main/mcp/tools/uia/find-chat-window.ts) with the checks of this project in front of it.
import type { ChatContentFormat, ChatWindowFinder, ChatWindowRoute, ChatWindowRouteDetail, EnvironmentChecker } from '../../official-line-uia/index.js';
import { decidePermission, type PermissionPolicyConfig, type PermissionStore } from '../permissions/policy.js';
import type { RateLimiter } from '../system/rate-limit.js';
import type { UiaLock } from '../system/uia-lock.js';
import { checkTargetFront } from '../target/front-checks.js';
import type { OfficialLineOrigin } from '../types.js';
import { buildChatContentExpectation, type FindExpectationConfig, type FindExpectationStore } from './find-expectation.js';

/** Error codes that this dispatcher makes itself. Lower codes (`environment_check_*`, `chat_window_*`, permission codes) pass through. */
export const FIND_CHAT_ERROR_CODES = ['official_line_target_not_found', 'official_line_title_mismatch', 'official_line_account_unverified',
  'official_line_target_has_agent', 'official_line_no_primary_admin', 'official_line_chat_type_invalid', 'official_line_cancelled'] as const;
export type FindChatErrorCode = typeof FIND_CHAT_ERROR_CODES[number];

/** What the dispatcher reads from the database (OfficialLineControlRepository satisfies it). */
export interface FindChatStore extends FindExpectationStore, PermissionStore {
  findPrimaryAdminAccountId(): Promise<string | null>;
  getChat(accountId: string, chatType: string, chatId: string): Promise<{ title: string | null } | null>;
  isAgentChat(primaryAdminAccountId: string, chatType: string, chatId: string): Promise<boolean>;
}

export interface FindChatConfig {
  /** Same-name chat expectation limits (the time limit of one LineUia request lives in the UIA client configuration). */
  expectation: FindExpectationConfig;
  permission: PermissionPolicyConfig;
}

export interface FindChatDeps {
  store: FindChatStore;
  /** True when the external monitor source of the Primary Admin account is verified and in the monitoring state (see ExternalMonitorRepository). */
  isAccountVerified(accountId: string): Promise<boolean>;
  rateLimiter: RateLimiter;
  lock: UiaLock;
  environment: EnvironmentChecker;
  finder: ChatWindowFinder;
  config: FindChatConfig;
  /** Diagnostic hook: stage, code and cause only. It never gets a chat name or a message text. */
  onStep?(step: { stage: 'locate' | 'environment'; ok: boolean; code?: string; cause?: string; route?: ChatWindowRoute; searchCode?: string; elapsedMs: number }): void;
}

export interface FindChatRequest {
  chatType: string;
  chatId: string;
  title: string;
  origin: OfficialLineOrigin;
}

export type FindChatResult =
  | { ok: true; title: string; window: 'main' | 'separate'; alreadyOpen: boolean; titleMatch: string | null; chatKind: string | null;
    contentVerified: boolean; lineVersion: string | null }
  | { ok: false; code: string; cause?: string; lineVersion?: string };

const fail = (code: string, cause?: string, lineVersion?: string): FindChatResult =>
  ({ ok: false, code, ...(cause === undefined ? {} : { cause }), ...(lineVersion === undefined ? {} : { lineVersion }) });

export async function findChat(deps: FindChatDeps, request: FindChatRequest, signal: AbortSignal): Promise<FindChatResult> {
  const front = await checkTargetFront(deps, request);
  if (!front.ok) return fail(front.code);
  const { accountId, chatType } = front;
  const decision = decidePermission({
    level: await deps.store.getLevel(accountId, request.chatType, request.chatId), defaultLevel: await deps.store.getDefaultLevel(),
    action: 'find', chatType, sendStopped: await deps.store.isSendStopped(),
  }, deps.config.permission);
  if (decision.outcome === 'deny') return fail(decision.code);
  if (decision.outcome !== 'allow') return fail('official_line_permission_denied');
  // The expectation is read before the lock: a database read must not hold the single UIA slot.
  const expectation = await buildChatContentExpectation(deps.store, accountId, request.title,
    { chatType: request.chatType, chatId: request.chatId }, deps.config.expectation);
  if (expectation === null) return fail('official_line_target_not_found');

  const locked = await deps.lock.runExclusive(async (): Promise<FindChatResult> => {
    const envStart = Date.now();
    const env = await deps.environment.check(signal);
    if (!env.ok) {
      deps.onStep?.({ stage: 'environment', ok: false, code: env.code, ...(env.cause === undefined ? {} : { cause: env.cause }), elapsedMs: Date.now() - envStart });
      return fail(env.code, env.cause, env.version);
    }
    deps.onStep?.({ stage: 'environment', ok: true, elapsedMs: Date.now() - envStart });
    const start = Date.now();
    let route: ChatWindowRoute | undefined;
    let searchCode: string | undefined;
    const found = await deps.finder.find(request.title, signal, expectation, {
      backgroundOnly: true,
      onRoute: (r: ChatWindowRoute, detail?: ChatWindowRouteDetail) => { route = r; searchCode = detail?.searchCode; },
    });
    deps.onStep?.({ stage: 'locate', ok: found.ok, elapsedMs: Date.now() - start,
      ...(found.ok ? {} : { code: found.code, ...(found.cause === undefined ? {} : { cause: found.cause }) }),
      ...(route === undefined ? {} : { route }), ...(searchCode === undefined ? {} : { searchCode }) });
    if (!found.ok) return fail(found.code, found.cause, found.lineVersion);
    const { ok: _ok, ...rest } = found;
    return { ok: true, ...rest };
  }, signal);
  if (!locked.ok) return fail('official_line_cancelled', locked.code);
  return locked.value;
}

/** The format values the assembly point passes (type re-exported so the assembly point imports one file). */
export type { ChatContentFormat };
