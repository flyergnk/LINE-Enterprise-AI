// F9〈權限〉：通話動作的判斷（純函式，LineBridge 新寫；policy.ts 不改）。
// - hidden 聊天室：一律拒絕，get_call_state 也不列出。
// - answer、open_stream、set_camera：要「可接聽」開著。
// - decline、hang_up：只要不是 hidden。
// - 聊天室認不出來（同名、DB 沒有）時：不能接聽、不能串流；拒接、掛斷照樣允許（不會讓對方聽到或看到任何東西）。
// - LINE 帳號還沒確認（M12 send guard）：不能接聽、不能串流、不能開鏡頭。
// - agent 登記：接聽、串流、開鏡頭要帶這個 LINE 帳號登記的 token；沒帶、無效、或是別的帳號登記的都拒絕。
// Port note: the original comments above stay as they are. Target differences: the imports (effectiveLevel and the level type come from the
// official-line-control module) and the level type name (OfficialLineLevel). The logic and the error codes are the same as the original.
import { effectiveLevel, type OfficialLineLevel } from '../official-line-control/index.js';

export const CALL_PERMISSION_ACTIONS = ['answer', 'open_stream', 'set_camera', 'decline', 'hang_up'] as const;
export type CallPermissionAction = typeof CALL_PERMISSION_ACTIONS[number];

export const CALL_PERMISSION_ERROR_CODES = ['permission_hidden', 'permission_call_answer_off', 'permission_call_chat_unknown',
  'permission_account_unverified', 'permission_agent_not_registered', 'permission_agent_token_invalid',
  'permission_agent_other_account'] as const;
export type CallPermissionErrorCode = typeof CALL_PERMISSION_ERROR_CODES[number];

export interface CallPermissionInput {
  action: CallPermissionAction;
  /**
   * 認出的聊天室；認不出來是 null。
   * `level`: The effective level of the chat: the caller applies the stored default level first (effectiveLevel(level, defaultLevel)).
   * In the target, the store returns null for a chat without its own level, so the caller must not pass that null here.
   */
  chat: { level: OfficialLineLevel | null; callAnswer: boolean } | null;
  accountVerified: boolean;
  /** 呼叫者的登記狀態（MCP Authorization 標頭）。 */
  agent: 'registered' | 'none' | 'invalid' | 'other_account';
}

const AGENT_DENIED = { none: 'permission_agent_not_registered', invalid: 'permission_agent_token_invalid',
  other_account: 'permission_agent_other_account' } as const;

export type CallPermissionDecision = { allowed: true } | { allowed: false; code: CallPermissionErrorCode };

const NEEDS_ANSWER_SWITCH: readonly CallPermissionAction[] = ['answer', 'open_stream', 'set_camera'];

export function decideCallAction(input: CallPermissionInput): CallPermissionDecision {
  if (input.chat && effectiveLevel(input.chat.level) === 'hidden') return { allowed: false, code: 'permission_hidden' };
  if (!NEEDS_ANSWER_SWITCH.includes(input.action)) return { allowed: true };
  if (input.agent !== 'registered') return { allowed: false, code: AGENT_DENIED[input.agent] };
  if (!input.accountVerified) return { allowed: false, code: 'permission_account_unverified' };
  if (!input.chat) return { allowed: false, code: 'permission_call_chat_unknown' };
  if (!input.chat.callAnswer) return { allowed: false, code: 'permission_call_answer_off' };
  return { allowed: true };
}

/**
 * get_call_state、call_incoming 事件：hidden 聊天室的來電不列出。
 * `chat.level`: The effective level of the chat: the caller applies the stored default level first (effectiveLevel(level, defaultLevel)).
 * In the target, the store returns null for a chat without its own level, so the caller must not pass that null here.
 */
export function callVisible(chat: { level: OfficialLineLevel | null } | null): boolean {
  return chat === null || effectiveLevel(chat.level) !== 'hidden';
}
