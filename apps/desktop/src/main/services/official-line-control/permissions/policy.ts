// Permission decision component (port of LineBridge F5). Input: chat level, action, chat type and the global stop switch.
// Output: allow, deny or needs approval. It does not wait and does not write a log.
// - Levels: hidden allows nothing; read allows find only; confirm needs approval to send; auto sends at once.
// - A chat without its own level uses the default level of the settings.
// - When the global stop switch is on, no chat can take a send or a delete.
// Differences from the LineBridge original (spec: official-line-control.md, Chat levels):
// - A chat is identified by account + chatType + chatId. The actions are find, send and delete (reading is not part of this module).
// - No chat type is unsendable by configuration. The tool guard, filterVisible and the IPC input check are not part of this phase.
// - The stores are asynchronous (PostgreSQL). The default level comes from the store (unset = read, invalid stored value = hidden).
// - Error codes carry the prefix official_line_. The spec names official_line_permission_denied and official_line_send_stopped.
import { isOfficialLineChatType, type ChatTarget, type OfficialLineChatType, type OfficialLineLevel } from '../types.js';

/** Error codes of the permission component. */
export const PERMISSION_ERROR_CODES = [
  /** The chat is hidden: every action is refused. */
  'official_line_permission_hidden',
  /** The chat is read: send and delete are refused (spec name). */
  'official_line_permission_denied',
  /** The global stop switch is on (spec name). */
  'official_line_send_stopped',
  /** The chat type cannot take a delete (only community can, F5). */
  'official_line_permission_chat_type_not_deletable',
  /** The level is confirm: the decision only reports it, it does not wait for approval. */
  'official_line_permission_approval_required',
  /** The send recheck cannot read a chat from the target. */
  'official_line_permission_target_required',
] as const;
export type PermissionErrorCode = typeof PERMISSION_ERROR_CODES[number];

/** Level of a chat when neither the chat nor the settings hold a level (spec: Chat levels). */
export const DEFAULT_PERMISSION_LEVEL: OfficialLineLevel = 'read';

/** Actions of the permission decision: find a chat, send, delete a message. */
export const PERMISSION_ACTIONS = ['find', 'send', 'delete'] as const;
export type PermissionAction = typeof PERMISSION_ACTIONS[number];

export type { ChatTarget };

export type PermissionDecision =
  | { outcome: 'allow' }
  | { outcome: 'deny'; code: PermissionErrorCode }
  | { outcome: 'needs_approval' };

export interface PermissionPolicyConfig {
  /** Chat types that can take a delete (F5: community). Without this list no chat can take a delete. */
  deletableChatTypes?: readonly OfficialLineChatType[];
}

export interface PermissionInput {
  /** The level stored for the chat; null means none, and the default level applies. */
  level: OfficialLineLevel | null;
  /** The default level of the settings (the level of a chat that has no level of its own). */
  defaultLevel: OfficialLineLevel;
  action: PermissionAction;
  chatType: OfficialLineChatType;
  /** True when the global stop switch is on. */
  sendStopped: boolean;
}

/** The level after the default is applied. defaultLevel is the default level of the settings (read when not given). */
export function effectiveLevel(level: OfficialLineLevel | null, defaultLevel: OfficialLineLevel = DEFAULT_PERMISSION_LEVEL): OfficialLineLevel {
  return level ?? defaultLevel;
}

/** A schedule job and a task job have nobody present to approve: an item to a `confirm` chat is denied, with no approval card and no wait. */
export const isUnattendedJobPrincipal = (principalId: string): boolean => principalId === 'internal:schedule' || principalId.startsWith('internal:task:');

/** Pure function: the level table of the spec and the delete chat type rule. */
export function decidePermission(input: PermissionInput, config: PermissionPolicyConfig): PermissionDecision {
  const level = effectiveLevel(input.level, input.defaultLevel);
  if (level === 'hidden') return { outcome: 'deny', code: 'official_line_permission_hidden' };
  if (input.action === 'find') return { outcome: 'allow' };
  if (input.sendStopped) return { outcome: 'deny', code: 'official_line_send_stopped' };
  if (input.action === 'delete') {
    if (!(config.deletableChatTypes ?? []).includes(input.chatType)) return { outcome: 'deny', code: 'official_line_permission_chat_type_not_deletable' };
  }
  if (level === 'confirm') return { outcome: 'needs_approval' };
  // Only the level auto allows. Every other value (read, or a value that is not a level) is denied.
  if (level === 'auto') return { outcome: 'allow' };
  return { outcome: 'deny', code: 'official_line_permission_denied' };
}

/** Reads accountId, chatType and chatId from a target; null unless all three are valid. */
export function targetFromArguments(args: Record<string, unknown>): ChatTarget | null {
  const { accountId, chatType, chatId } = args;
  if (typeof accountId !== 'string' || accountId.length === 0 || !isOfficialLineChatType(chatType)
    || typeof chatId !== 'string' || chatId.length === 0) return null;
  return { accountId, chatType, chatId };
}

/** The data that the permission decision reads (the repository of the database package satisfies this interface). */
export interface PermissionStore {
  getLevel(accountId: string, chatType: string, chatId: string): Promise<OfficialLineLevel | null>;
  getDefaultLevel(): Promise<OfficialLineLevel>;
  isSendStopped(): Promise<boolean>;
}

/**
 * Permission recheck before an item is sent (called before each item of the send queue starts). While the call waits for approval or
 * in the queue, the user can turn on the global stop switch or change the level to read, hidden or confirm:
 * - Refused: the item is not sent, and the code of the refusal is returned.
 * - Needs approval (confirm): the item can go only when this batch was approved. A batch that was not approved (auto at the start,
 *   confirm while queued) returns official_line_permission_approval_required and is not sent.
 * Returns null when the item can be sent.
 */
export function createSendRecheck(store: PermissionStore, config: PermissionPolicyConfig, action: 'send' | 'delete' = 'send'):
  (target: { accountId: string; chatType: string; chatId: string }, approved: boolean) => Promise<PermissionErrorCode | null> {
  return async (target, approved) => {
    const parsed = targetFromArguments(target);
    if (!parsed) return 'official_line_permission_target_required';
    const decision = decidePermission({ level: await store.getLevel(parsed.accountId, parsed.chatType, parsed.chatId),
      defaultLevel: await store.getDefaultLevel(), action, chatType: parsed.chatType, sendStopped: await store.isSendStopped() }, config);
    if (decision.outcome === 'deny') return decision.code;
    if (decision.outcome === 'needs_approval' && !approved) return 'official_line_permission_approval_required';
    return null;
  };
}
