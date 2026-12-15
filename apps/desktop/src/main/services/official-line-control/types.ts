// Shared value types of the official-line-control module. The values are the same strings as the columns of migration 188 and of
// packages/database/src/official-line-control-repository.ts. The module does not import the database package; the stores are interfaces.

/** Chat types of a conversation. Same set as ChatTypeSchema of the contracts package. */
export const OFFICIAL_LINE_CHAT_TYPES = ['direct', 'group', 'room', 'community', 'thread'] as const;
export type OfficialLineChatType = typeof OFFICIAL_LINE_CHAT_TYPES[number];

/** Level of a chat (spec: Chat levels). */
export const OFFICIAL_LINE_LEVELS = ['hidden', 'read', 'confirm', 'auto'] as const;
export type OfficialLineLevel = typeof OFFICIAL_LINE_LEVELS[number];

export function isOfficialLineLevel(value: unknown): value is OfficialLineLevel {
  return typeof value === 'string' && (OFFICIAL_LINE_LEVELS as readonly string[]).includes(value);
}

export function isOfficialLineChatType(value: unknown): value is OfficialLineChatType {
  return typeof value === 'string' && (OFFICIAL_LINE_CHAT_TYPES as readonly string[]).includes(value);
}

/** Actions that write to the official LINE client. `find` is not here: it only opens a chat. */
export const OFFICIAL_LINE_WRITE_ACTIONS = ['send', 'delete'] as const;
export type OfficialLineWriteAction = typeof OFFICIAL_LINE_WRITE_ACTIONS[number];

/** Source of a call (internal job, desktop UI, external MCP client, ACP bot). */
export const OFFICIAL_LINE_ORIGINS = ['internal_job', 'ui', 'external_client', 'acp_bot'] as const;
export type OfficialLineOrigin = typeof OFFICIAL_LINE_ORIGINS[number];

/** A chat of the Primary Admin account. */
export interface ChatTarget {
  accountId: string;
  chatType: OfficialLineChatType;
  chatId: string;
}
