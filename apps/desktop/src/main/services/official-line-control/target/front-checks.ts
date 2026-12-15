// Front part shared by the find flow and the send flow (official-line-control.md). One function, one order:
// rate limit -> chat-type check -> stored chat -> title check -> account verification -> Agent-chat check.
// Both dispatchers call this function; neither copies it. It reads the store and holds no state.
import type { RateLimiter } from '../system/rate-limit.js';
import { isOfficialLineChatType, type OfficialLineChatType } from '../types.js';

/** Error codes that this front part makes itself. */
export const TARGET_FRONT_ERROR_CODES = ['official_line_target_not_found', 'official_line_title_mismatch', 'official_line_account_unverified',
  'official_line_target_has_agent', 'official_line_no_primary_admin', 'official_line_chat_type_invalid', 'official_line_rate_limit_exceeded'] as const;
export type TargetFrontErrorCode = typeof TARGET_FRONT_ERROR_CODES[number];

/** What the front part reads from the database (OfficialLineControlRepository satisfies it). */
export interface TargetFrontStore {
  findPrimaryAdminAccountId(): Promise<string | null>;
  getChat(accountId: string, chatType: string, chatId: string): Promise<{ title: string | null } | null>;
  isAgentChat(primaryAdminAccountId: string, chatType: string, chatId: string): Promise<boolean>;
}

export interface TargetFrontDeps {
  store: TargetFrontStore;
  /** True when the external monitor source of the Primary Admin account is verified and its reader completed verification. */
  isAccountVerified(accountId: string): Promise<boolean>;
  rateLimiter: RateLimiter;
}

export interface TargetFrontRequest { chatType: string; chatId: string; title: string }

/** On success the chat type is the checked value (a known chat type), so the caller needs no second check. */
export type TargetFrontResult = { ok: true; accountId: string; chatType: OfficialLineChatType }
  /** `accountId` and `chatType` are set only when the chat is known and stored (account unverified, Agent chat): the send flow then gives each item a result. */
  | { ok: false; code: TargetFrontErrorCode; accountId?: string; chatType?: OfficialLineChatType };

/** Runs the front checks. The rate limiter is used once for each call. */
export async function checkTargetFront(deps: TargetFrontDeps, request: TargetFrontRequest): Promise<TargetFrontResult> {
  if (!deps.rateLimiter.tryAcquire()) return { ok: false, code: 'official_line_rate_limit_exceeded' };
  if (!isOfficialLineChatType(request.chatType)) return { ok: false, code: 'official_line_chat_type_invalid' };
  const accountId = await deps.store.findPrimaryAdminAccountId();
  if (accountId === null) return { ok: false, code: 'official_line_no_primary_admin' };
  const chat = await deps.store.getChat(accountId, request.chatType, request.chatId);
  if (!chat || chat.title === null) return { ok: false, code: 'official_line_target_not_found' };
  if (chat.title !== request.title) return { ok: false, code: 'official_line_title_mismatch' };
  if (!await deps.isAccountVerified(accountId)) return { ok: false, code: 'official_line_account_unverified', accountId, chatType: request.chatType };
  if (await deps.store.isAgentChat(accountId, request.chatType, request.chatId)) {
    return { ok: false, code: 'official_line_target_has_agent', accountId, chatType: request.chatType };
  }
  return { ok: true, accountId, chatType: request.chatType };
}
