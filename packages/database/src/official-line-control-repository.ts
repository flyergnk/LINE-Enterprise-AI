import type { Pool } from 'pg';
import { OFFICIAL_LINE_DEFAULT_LEVEL_KEY, OFFICIAL_LINE_SEND_STOPPED_KEY } from './settings-repository.js';
import { resolveThreadParentChatId } from './agent-permissions.js';
import { PEER_CONTACT_JOIN, SENDER_CONTACT_JOIN, nameFragments, ownMessageSql } from './name-resolution.js';

/**
 * Persistence of official LINE control (docs/architecture/official-line-control.md): per-chat levels, the two settings, approval
 * requests and the send log. A chat is identified by account_id + chat_type + chat_id. No method logs or stores message text or a file name.
 * Time values that cross this interface are milliseconds since the Unix epoch (numbers); the database stores timestamptz.
 */

export const OFFICIAL_LINE_LEVELS = ['hidden', 'read', 'confirm', 'auto'] as const;
export type OfficialLineLevel = typeof OFFICIAL_LINE_LEVELS[number];
export const OFFICIAL_LINE_CHAT_TYPES = ['direct', 'group', 'room', 'community', 'thread'] as const;
export type OfficialLineChatType = typeof OFFICIAL_LINE_CHAT_TYPES[number];
export const OFFICIAL_LINE_ACTIONS = ['send', 'delete'] as const;
export type OfficialLineAction = typeof OFFICIAL_LINE_ACTIONS[number];
export const OFFICIAL_LINE_ORIGINS = ['internal_job', 'ui', 'external_client', 'acp_bot'] as const;
export type OfficialLineOrigin = typeof OFFICIAL_LINE_ORIGINS[number];
export const OFFICIAL_LINE_PENDING_DECISIONS = ['approved', 'rejected', 'expired', 'cancelled'] as const;
export type OfficialLinePendingDecision = typeof OFFICIAL_LINE_PENDING_DECISIONS[number];
export const OFFICIAL_LINE_ITEM_KINDS = ['text', 'image', 'file', 'delete'] as const;
export type OfficialLineItemKind = typeof OFFICIAL_LINE_ITEM_KINDS[number];
export const OFFICIAL_LINE_SEND_STATUSES = ['sent', 'failed', 'unknown', 'denied', 'rejected', 'expired', 'skipped'] as const;
export type OfficialLineSendStatus = typeof OFFICIAL_LINE_SEND_STATUSES[number];

/** Level of a chat that has no stored level and no stored default. */
export const OFFICIAL_LINE_UNSET_DEFAULT_LEVEL: OfficialLineLevel = 'read';

export type OfficialLineControlErrorCode = 'official_line_control_invalid_level' | 'official_line_control_invalid_decision';

function invalid(code: OfficialLineControlErrorCode): Error {
  return Object.assign(new Error(code), { code });
}

export function isOfficialLineLevel(value: unknown): value is OfficialLineLevel {
  return typeof value === 'string' && (OFFICIAL_LINE_LEVELS as readonly string[]).includes(value);
}

export interface OfficialLineChatLevel { accountId: string; chatType: OfficialLineChatType; chatId: string; level: OfficialLineLevel; updatedAt: Date }

export interface OfficialLinePendingEntry {
  pendingId: string;
  accountId: string;
  chatType: OfficialLineChatType;
  chatId: string;
  action: OfficialLineAction;
  principalId: string;
  origin: OfficialLineOrigin;
  /** The content that the UI shows. The database clears it when the row leaves 'pending'. */
  items: readonly unknown[];
  createdAt: number;
  expiresAt: number;
}

export interface OfficialLinePendingRecord extends Omit<OfficialLinePendingEntry, 'items'> { items: readonly unknown[] }

export interface OfficialLineSendEntry {
  sendId: string;
  callId: string;
  itemIndex: number;
  accountId: string;
  chatType: OfficialLineChatType;
  chatId: string;
  action: OfficialLineAction;
  itemKind: OfficialLineItemKind;
  status: OfficialLineSendStatus;
  /** 'code' or 'code:lower_code'. Lower codes can chain ('code:lower:lower'), at most four lower codes. */
  errorCode: string | null;
  principalId: string;
  origin: OfficialLineOrigin;
  /** The id of the message that a delete removes. Null for every other action. */
  targetMessageId: string | null;
}

export interface OfficialLineSendRecord extends OfficialLineSendEntry { createdAt: Date; confirmedMessageId: string | null }

interface SendRow {
  send_id: string; call_id: string; item_index: number; account_id: string; chat_type: OfficialLineChatType; chat_id: string;
  action: OfficialLineAction; item_kind: OfficialLineItemKind; status: OfficialLineSendStatus; error_code: string | null;
  principal_id: string; origin: OfficialLineOrigin; target_message_id: string | null; created_at: Date; confirmed_message_id: string | null;
}

/** One stored message of a chat, as the same-name chat check of the official LINE find needs it. Newest first when listed. */
export interface OfficialLineChatMessage {
  direction: 'inbound' | 'outbound';
  senderName: string | null;
  kind: string;
  text: string | null;
  recalled: boolean;
  /** ISO time of the message. */
  occurredAt: string;
  /** Keyset position of this row: pass it as `after` to read the next (older) page. */
  key: { occurredAt: string; messageId: string };
}

export class OfficialLineControlRepository {
  constructor(private readonly pool: Pool) {}

  // ---- Primary Admin chats (read side of the find flow) ----

  /** The account of the Primary Admin role that is not paused, or null. */
  async findPrimaryAdminAccountId(): Promise<string | null> {
    const result = await this.pool.query<{ account_id: string }>(
      "SELECT account_id FROM line_accounts WHERE product_role = 'PRIMARY_ADMIN' AND mode <> 'PAUSED' ORDER BY account_id LIMIT 1");
    return result.rows[0]?.account_id ?? null;
  }

  /**
   * The stored chat of one account. `title` is the name that `list_targets` shows (`conversationTitle`): the chat title, else the nickname or
   * the display name of the peer contact. Null when the account has no such chat.
   */
  async getChat(accountId: string, chatType: string, chatId: string): Promise<{ title: string | null } | null> {
    const result = await this.pool.query<{ title: string | null }>(
      `SELECT ${nameFragments(false).title} AS title
         FROM conversations c ${PEER_CONTACT_JOIN}
        WHERE c.account_id = $1 AND c.chat_type = $2 AND c.chat_id = $3 AND c.chat_id <> '__local_agent_room__'`,
      [accountId, chatType, chatId]);
    const row = result.rows[0];
    return row ? { title: row.title } : null;
  }

  /** Every chat of the account whose name is exactly `title` (chat title, or nickname or display name of the peer contact). */
  async listChatsByName(accountId: string, title: string): Promise<Array<{ chatType: OfficialLineChatType; chatId: string }>> {
    const result = await this.pool.query<{ chat_type: OfficialLineChatType; chat_id: string }>(
      `SELECT c.chat_type, c.chat_id
         FROM conversations c ${PEER_CONTACT_JOIN}
        WHERE c.account_id = $1 AND c.chat_id <> '__local_agent_room__'
          AND (c.title = $2 OR peer_contact.nickname = $2 OR peer_contact.display_name = $2)
        ORDER BY c.chat_type, c.chat_id`,
      [accountId, title]);
    return result.rows.map((row) => ({ chatType: row.chat_type, chatId: row.chat_id }));
  }

  /**
   * One page of the stored messages of a chat, newest first. The text is the stored text (it is not redacted): the caller only compares it
   * with what the official LINE client shows and never returns it. `kinds` keeps these kinds only; `excludeKinds` drops these kinds.
   */
  async listChatMessages(accountId: string, input: { chatType: string; chatId: string; kinds?: readonly string[]; excludeKinds?: readonly string[];
    limit: number; after?: { occurredAt: string; messageId: string } }): Promise<OfficialLineChatMessage[]> {
    const names = nameFragments(false);
    const limit = Math.max(1, Math.min(200, Math.trunc(input.limit)));
    const result = await this.pool.query<{ message_id: string; sender_name: string | null; direction: 'inbound' | 'outbound'; kind: string;
      text_content: string | null; recalled: boolean; occurred_at: Date; occurred_key: string }>(
      `SELECT m.message_id, ${names.sender} AS sender_name,
              CASE WHEN ${ownMessageSql('m', 'la')} THEN 'outbound' ELSE 'inbound' END AS direction,
              m.kind, m.text_content,
              COALESCE((m.content->>'type' = 'unsent' OR m.raw ? 'sourceDeleted'), false) AS recalled,
              m.occurred_at, to_char(m.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_key
         FROM messages m
         JOIN line_accounts la ON la.account_id = m.account_id
         LEFT JOIN conversations c ON c.account_id = m.account_id AND c.chat_type = m.chat_type AND c.chat_id = m.chat_id
         LEFT JOIN conversation_members cm ON cm.account_id = m.account_id AND cm.chat_type = m.chat_type AND cm.chat_id = m.chat_id
          AND cm.member_id = m.sender_id
         ${SENDER_CONTACT_JOIN}
         ${PEER_CONTACT_JOIN}
        WHERE m.account_id = $1 AND m.chat_type = $2 AND m.chat_id = $3
          AND (m.kind <> 'event' OR m.content IS NOT NULL)
          AND ($4::text[] IS NULL OR m.kind = ANY($4::text[]))
          AND ($5::text[] IS NULL OR NOT (m.kind = ANY($5::text[])))
          AND ($6::timestamptz IS NULL OR (m.occurred_at, m.message_id) < ($6::timestamptz, $7::text))
        ORDER BY m.occurred_at DESC, m.message_id DESC
        LIMIT $8`,
      [accountId, input.chatType, input.chatId, input.kinds ? [...input.kinds] : null, input.excludeKinds ? [...input.excludeKinds] : null,
        input.after?.occurredAt ?? null, input.after?.messageId ?? null, limit]);
    return result.rows.map((row) => ({ direction: row.direction, senderName: row.sender_name, kind: row.kind, text: row.text_content,
      recalled: row.recalled, occurredAt: row.occurred_at.toISOString(), key: { occurredAt: row.occurred_key, messageId: row.message_id } }));
  }

  /**
   * The message that each given message replies to (`messages.reply_to_message_id`), for the messages of one chat. A message that is not a
   * reply is not in the map. One query for the whole page set (the delete lookup needs the reply target of each text message).
   */
  async listReplyTargets(accountId: string, chatType: string, chatId: string, messageIds: readonly string[]): Promise<Map<string, string>> {
    if (messageIds.length === 0) return new Map();
    const result = await this.pool.query<{ message_id: string; reply_to_message_id: string }>(
      `SELECT message_id, reply_to_message_id FROM messages
        WHERE account_id = $1 AND chat_type = $2 AND chat_id = $3 AND message_id = ANY($4::text[]) AND reply_to_message_id IS NOT NULL`,
      [accountId, chatType, chatId, [...messageIds]]);
    return new Map(result.rows.map((row) => [row.message_id, row.reply_to_message_id]));
  }

  // ---- levels ----

  /** The level of one chat, or null when the chat has no level of its own. */
  async getLevel(accountId: string, chatType: string, chatId: string): Promise<OfficialLineLevel | null> {
    const result = await this.pool.query<{ level: string }>(
      'SELECT level FROM official_line_chat_levels WHERE account_id = $1 AND chat_type = $2 AND chat_id = $3', [accountId, chatType, chatId]);
    const level = result.rows[0]?.level;
    return isOfficialLineLevel(level) ? level : null;
  }

  async listLevels(accountId: string): Promise<OfficialLineChatLevel[]> {
    const result = await this.pool.query<{ account_id: string; chat_type: OfficialLineChatType; chat_id: string; level: OfficialLineLevel; updated_at: Date }>(
      'SELECT account_id, chat_type, chat_id, level, updated_at FROM official_line_chat_levels WHERE account_id = $1 ORDER BY chat_type, chat_id', [accountId]);
    return result.rows.map((row) => ({ accountId: row.account_id, chatType: row.chat_type, chatId: row.chat_id, level: row.level, updatedAt: row.updated_at }));
  }

  async setLevel(accountId: string, chatType: OfficialLineChatType, chatId: string, level: OfficialLineLevel): Promise<void> {
    if (!isOfficialLineLevel(level)) throw invalid('official_line_control_invalid_level');
    await this.pool.query(
      `INSERT INTO official_line_chat_levels (account_id, chat_type, chat_id, level) VALUES ($1, $2, $3, $4)
       ON CONFLICT (account_id, chat_type, chat_id) DO UPDATE SET level = EXCLUDED.level, updated_at = now()`,
      [accountId, chatType, chatId, level]);
  }

  /** Removes the level of one chat, so the chat uses the default level again. Returns true when a row was removed. */
  async clearLevel(accountId: string, chatType: OfficialLineChatType, chatId: string): Promise<boolean> {
    const result = await this.pool.query(
      'DELETE FROM official_line_chat_levels WHERE account_id = $1 AND chat_type = $2 AND chat_id = $3', [accountId, chatType, chatId]);
    return result.rowCount === 1;
  }

  // ---- settings ----

  /** A missing row means 'read'. A stored value that is not one of the four levels means 'hidden'. */
  async getDefaultLevel(): Promise<OfficialLineLevel> {
    const result = await this.pool.query<{ value: unknown }>('SELECT value FROM app_settings WHERE key = $1', [OFFICIAL_LINE_DEFAULT_LEVEL_KEY]);
    if (result.rows.length === 0) return OFFICIAL_LINE_UNSET_DEFAULT_LEVEL;
    const value = result.rows[0]?.value;
    return isOfficialLineLevel(value) ? value : 'hidden';
  }

  async setDefaultLevel(level: OfficialLineLevel): Promise<void> {
    if (!isOfficialLineLevel(level)) throw invalid('official_line_control_invalid_level');
    await this.pool.query(
      'INSERT INTO app_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()',
      [OFFICIAL_LINE_DEFAULT_LEVEL_KEY, JSON.stringify(level)]);
  }

  /** Fails closed. No row means false. The exact value {"enabled": false} means false. Every other stored value means true. */
  async isSendStopped(): Promise<boolean> {
    const result = await this.pool.query<{ value: unknown }>('SELECT value FROM app_settings WHERE key = $1', [OFFICIAL_LINE_SEND_STOPPED_KEY]);
    if (result.rows.length === 0) return false;
    const value = result.rows[0]?.value;
    const isOff = typeof value === 'object' && value !== null && !Array.isArray(value)
      && Object.keys(value).length === 1 && (value as { enabled?: unknown }).enabled === false;
    return !isOff;
  }

  async setSendStopped(stopped: boolean): Promise<void> {
    await this.pool.query(
      'INSERT INTO app_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()',
      [OFFICIAL_LINE_SEND_STOPPED_KEY, JSON.stringify({ enabled: stopped })]);
  }

  // ---- approval requests ----

  async createPending(entry: OfficialLinePendingEntry): Promise<void> {
    await this.pool.query(
      `INSERT INTO official_line_pending (pending_id, account_id, chat_type, chat_id, action, principal_id, origin, items, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, to_timestamp($9::double precision / 1000.0), to_timestamp($10::double precision / 1000.0))`,
      [entry.pendingId, entry.accountId, entry.chatType, entry.chatId, entry.action, entry.principalId, entry.origin,
        JSON.stringify(entry.items), entry.createdAt, entry.expiresAt]);
  }

  /** Moves one row from 'pending' to the decision and clears items in the same statement. False when the row is missing or not 'pending'. */
  async decidePending(pendingId: string, state: OfficialLinePendingDecision, decidedAt: number): Promise<boolean> {
    if (!(OFFICIAL_LINE_PENDING_DECISIONS as readonly string[]).includes(state)) throw invalid('official_line_control_invalid_decision');
    const result = await this.pool.query(
      `UPDATE official_line_pending SET state = $2, items = NULL, decided_at = to_timestamp($3::double precision / 1000.0)
       WHERE pending_id = $1 AND state = 'pending'`,
      [pendingId, state, decidedAt]);
    return result.rowCount === 1;
  }

  /** The rows that still wait for a decision, oldest first. */
  async listPending(): Promise<OfficialLinePendingRecord[]> {
    const result = await this.pool.query<{ pending_id: string; account_id: string; chat_type: OfficialLineChatType; chat_id: string;
      action: OfficialLineAction; principal_id: string; origin: OfficialLineOrigin; items: unknown; created_ms: number; expires_ms: number }>(
      `SELECT pending_id, account_id, chat_type, chat_id, action, principal_id, origin, items,
              (EXTRACT(EPOCH FROM created_at) * 1000)::double precision AS created_ms, (EXTRACT(EPOCH FROM expires_at) * 1000)::double precision AS expires_ms
         FROM official_line_pending WHERE state = 'pending' ORDER BY created_at, pending_id`);
    return result.rows.map((row) => ({ pendingId: row.pending_id, accountId: row.account_id, chatType: row.chat_type, chatId: row.chat_id,
      action: row.action, principalId: row.principal_id, origin: row.origin, items: Array.isArray(row.items) ? row.items : [],
      createdAt: Math.round(Number(row.created_ms)), expiresAt: Math.round(Number(row.expires_ms)) }));
  }

  /** Sets every row that is still 'pending' to 'expired' (application start). Returns the ids of the changed rows. */
  async expireAllPending(decidedAt: number): Promise<string[]> {
    const result = await this.pool.query<{ pending_id: string }>(
      `UPDATE official_line_pending SET state = 'expired', items = NULL, decided_at = to_timestamp($1::double precision / 1000.0)
       WHERE state = 'pending' RETURNING pending_id`, [decidedAt]);
    return result.rows.map((row) => row.pending_id);
  }

  // ---- send log ----

  /** Inserts one log row. The log has one row per item of a call: a second insert of the same send_id or of the same (call_id, item_index) makes no row; the result is false then. */
  async insertSend(entry: OfficialLineSendEntry): Promise<boolean> {
    const result = await this.pool.query(
      `INSERT INTO official_line_sends (send_id, call_id, item_index, account_id, chat_type, chat_id, action, item_kind, status, error_code,
         principal_id, origin, target_message_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT DO NOTHING`,
      [entry.sendId, entry.callId, entry.itemIndex, entry.accountId, entry.chatType, entry.chatId, entry.action, entry.itemKind, entry.status,
        entry.errorCode, entry.principalId, entry.origin, entry.targetMessageId]);
    return result.rowCount === 1;
  }

  /** The newest log rows first. A row that has a delivery confirmation carries the confirmed message id. */
  async listRecentSends(limit: number): Promise<OfficialLineSendRecord[]> {
    const bounded = Math.min(Math.max(Math.trunc(limit), 1), 1000);
    const result = await this.pool.query<SendRow>(
      `SELECT s.send_id, s.call_id, s.item_index, s.account_id, s.chat_type, s.chat_id, s.action, s.item_kind, s.status, s.error_code,
              s.principal_id, s.origin, s.target_message_id, s.created_at, c.message_id AS confirmed_message_id
         FROM official_line_sends s LEFT JOIN official_line_send_confirmations c ON c.send_id = s.send_id
        ORDER BY s.created_at DESC, s.send_id DESC LIMIT $1`, [bounded]);
    return result.rows.map((row) => ({ sendId: row.send_id, callId: row.call_id, itemIndex: row.item_index, accountId: row.account_id,
      chatType: row.chat_type, chatId: row.chat_id, action: row.action, itemKind: row.item_kind, status: row.status, errorCode: row.error_code,
      principalId: row.principal_id, origin: row.origin, targetMessageId: row.target_message_id, createdAt: row.created_at,
      confirmedMessageId: row.confirmed_message_id }));
  }

  // ---- send mark (official_line_send_expectations, migration 204) ----

  /** Writes the expectation of one send item before its UIA action. The text is never stored: only its SHA-256 (null for an image or a file). */
  async insertSendExpectation(row: { sendId: string; accountId: string; chatType: OfficialLineChatType; chatId: string; kind: 'text' | 'image' | 'file';
    contentSha256: string | null; jobId: string | null; principalId: string; origin: OfficialLineOrigin }): Promise<void> {
    await this.pool.query(
      `INSERT INTO official_line_send_expectations (send_id, account_id, chat_type, chat_id, kind, content_sha256, job_id, principal_id, origin)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [row.sendId, row.accountId, row.chatType, row.chatId, row.kind, row.contentSha256, row.jobId, row.principalId, row.origin]);
  }

  /** Writes the result of the item once. A `failed` item no longer matches. */
  async settleSendExpectation(sendId: string, outcome: 'sent' | 'unknown' | 'failed'): Promise<void> {
    await this.pool.query('UPDATE official_line_send_expectations SET outcome = $2, settled_at = clock_timestamp() WHERE send_id = $1 AND outcome IS NULL', [sendId, outcome]);
  }

  // ---- Mention candidates ----

  /**
   * The members of one chat of the Primary Admin account that a text may mention, and the own member id of the account in that chat.
   * Data source (the external monitor stores no member list for a group or a room):
   * - the rows of conversation_members for the chat (the external monitor writes them only for a community and a thread), and
   * - every distinct sender id of the stored messages of the chat.
   * A member name is the name that the history shows: in a community or a thread only conversation_members.display_name; in a group or a room
   * the contact nickname, then the contact name, then conversation_members.display_name. A member without a name is left out.
   * selfMid is line_accounts.own_mid; in a community it is the own member id of the community (community_own_members); in a thread it is the
   * own member id of the parent community, and the members of the parent community are added. Two members with the same name stay in the list
   * (the mention component leaves an ambiguous name as plain text).
   */
  async listMentionCandidates(accountId: string, chatType: string, chatId: string): Promise<{ members: { mid: string; name: string }[]; selfMid: string | null }> {
    if (chatType !== 'thread') return this.mentionRows(accountId, chatType, chatId);
    const parent = await resolveThreadParentChatId(this.pool, accountId, chatId);
    if (parent === null) return { members: [], selfMid: null };
    const community = await this.mentionRows(accountId, 'community', parent);
    const inThread = await this.mentionRows(accountId, 'thread', chatId);
    const members = new Map(community.members.map((member) => [member.mid, member]));
    for (const member of inThread.members) if (!members.has(member.mid)) members.set(member.mid, member);
    return { members: [...members.values()], selfMid: community.selfMid };
  }

  private async mentionRows(accountId: string, chatType: string, chatId: string): Promise<{ members: { mid: string; name: string }[]; selfMid: string | null }> {
    const members = await this.pool.query<{ mid: string; name: string | null }>(
      `WITH ids AS (
         SELECT member_id AS mid FROM conversation_members WHERE account_id = $1 AND chat_type = $2 AND chat_id = $3
         UNION
         SELECT sender_id FROM messages WHERE account_id = $1 AND chat_type = $2 AND chat_id = $3 AND sender_id IS NOT NULL
       )
       SELECT ids.mid,
         CASE WHEN $2 IN ('community', 'thread') THEN NULLIF(cm.display_name, '')
              ELSE COALESCE(NULLIF(lc.nickname, ''), NULLIF(lc.display_name, ''), NULLIF(cm.display_name, '')) END AS name
       FROM ids
       LEFT JOIN conversation_members cm ON cm.account_id = $1 AND cm.chat_type = $2 AND cm.chat_id = $3 AND cm.member_id = ids.mid
       LEFT JOIN line_contacts lc ON lc.account_id = $1 AND lc.mid = ids.mid
       ORDER BY ids.mid`, [accountId, chatType, chatId]);
    const own = await this.pool.query<{ own_mid: string | null }>(
      `SELECT CASE WHEN $2 = 'community' THEN (
           SELECT o.own_member_mid FROM conversations oc
           JOIN community_own_members o ON o.account_id = oc.account_id AND o.square_mid = oc.native_metadata->>'communityId'
           WHERE oc.account_id = la.account_id AND oc.chat_type = $2 AND oc.chat_id = $3)
         WHEN $2 = 'thread' THEN NULL
         ELSE la.own_mid END AS own_mid
       FROM line_accounts la WHERE la.account_id = $1`, [accountId, chatType, chatId]);
    return {
      members: members.rows.flatMap((row) => row.name ? [{ mid: row.mid, name: row.name }] : []),
      selfMid: own.rows[0]?.own_mid ?? null,
    };
  }

  // ---- Agent chat ----

  /**
   * True when the chat is the direct chat with the Agent account, or a group or room that the Agent account is in.
   * Data that it reads (the account with product_role 'AGENT' in line_accounts):
   * - direct: the chat id is the peer MID, so it must equal the own_mid of the Agent account.
   * - group and room: (a) the Agent account has a conversations row with the same chat_type and chat_id (this part does not use own_mid), or
   *   (b) a conversation_members row with the same chat_type and chat_id and member_id = own_mid of the Agent account exists in the Agent
   *   account or in the Primary Admin account ($1).
   * The tables keep no leave marker, so a chat that the Agent account left stays refused (the answer is true).
   */
  async isAgentChat(primaryAdminAccountId: string, chatType: string, chatId: string): Promise<boolean> {
    const result = await this.pool.query<{ found: boolean }>(
      `SELECT ${agentChatSql('$1', '$2', '$3')} AS found`, [primaryAdminAccountId, chatType, chatId]);
    return result.rows[0]?.found === true;
  }

  // ---- Desktop settings page (chat list, send log view) ----

  /**
   * The chats of the Primary Admin account for the settings page: title (the `list_targets` name), type, own level (null = uses the default
   * level), unread count, time of the newest stored message and the Agent chat flag (the same rule as `isAgentChat`, one query).
   * Order: unread count first, then the newest message, then chat type and id. The local Agent room is not a chat of the account.
   */
  async listUiChats(accountId: string): Promise<OfficialLineUiChat[]> {
    return this.queryUiChats(accountId, null);
  }

  /** One chat of the list above, or null when the account has no such chat. */
  async getUiChat(accountId: string, chatType: string, chatId: string): Promise<OfficialLineUiChat | null> {
    return (await this.queryUiChats(accountId, { chatType, chatId }))[0] ?? null;
  }

  private async queryUiChats(accountId: string, only: { chatType: string; chatId: string } | null): Promise<OfficialLineUiChat[]> {
    const result = await this.pool.query<{ chat_type: OfficialLineChatType; chat_id: string; title: string | null; unread_count: number;
      latest_at: Date | null; level: string | null; is_agent: boolean }>(
      `SELECT c.chat_type, c.chat_id, ${nameFragments(false).title} AS title, c.unread_count,
              (SELECT max(m.occurred_at) FROM messages m
                WHERE m.account_id = c.account_id AND m.chat_type = c.chat_type AND m.chat_id = c.chat_id) AS latest_at,
              l.level, ${agentChatSql('$1', 'c.chat_type', 'c.chat_id')} AS is_agent
         FROM conversations c ${PEER_CONTACT_JOIN}
         LEFT JOIN official_line_chat_levels l
           ON l.account_id = c.account_id AND l.chat_type = c.chat_type AND l.chat_id = c.chat_id
        WHERE c.account_id = $1 AND c.chat_id <> '__local_agent_room__'
          AND c.chat_type IN ('direct', 'group', 'room', 'community', 'thread')
          AND ($2::text IS NULL OR (c.chat_type = $2 AND c.chat_id = $3))
        ORDER BY c.unread_count DESC, latest_at DESC NULLS LAST, c.chat_type, c.chat_id`,
      [accountId, only?.chatType ?? null, only?.chatId ?? null]);
    return result.rows.map((row) => ({ chatType: row.chat_type, chatId: row.chat_id, title: row.title ?? '', unreadCount: row.unread_count,
      latestMessageAt: row.latest_at === null ? null : row.latest_at.toISOString(), level: isOfficialLineLevel(row.level) ? row.level : null,
      isAgentChat: row.is_agent === true }));
  }

  /**
   * Send log rows for the settings page, newest first, with the chat title. `from` is inclusive and `to` is exclusive (ms since the epoch).
   * `chat` keeps the rows whose title contains the text (case ignored). The log has no message text, so there is no content filter.
   */
  async listUiSends(input: { limit: number; from?: number; to?: number; chat?: string }): Promise<OfficialLineUiSend[]> {
    const limit = Math.min(Math.max(Math.trunc(input.limit), 1), 1000);
    const title = nameFragments(false).title;
    const result = await this.pool.query<SendRow & { title: string | null }>(
      `SELECT s.send_id, s.call_id, s.item_index, s.account_id, s.chat_type, s.chat_id, s.action, s.item_kind, s.status, s.error_code,
              s.principal_id, s.origin, s.target_message_id, s.created_at, ${title} AS title
         FROM official_line_sends s
         LEFT JOIN conversations c ON c.account_id = s.account_id AND c.chat_type = s.chat_type AND c.chat_id = s.chat_id
         ${PEER_CONTACT_JOIN}
        WHERE ($1::double precision IS NULL OR s.created_at >= to_timestamp($1::double precision / 1000.0))
          AND ($2::double precision IS NULL OR s.created_at < to_timestamp($2::double precision / 1000.0))
          AND ($3::text IS NULL OR strpos(lower(COALESCE(${title}, '')), lower($3::text)) > 0)
        ORDER BY s.created_at DESC, s.send_id DESC LIMIT $4`,
      [input.from ?? null, input.to ?? null, input.chat && input.chat.length > 0 ? input.chat : null, limit]);
    return result.rows.map((row) => ({ sendId: row.send_id, createdAt: row.created_at.toISOString(), chatType: row.chat_type, chatId: row.chat_id,
      title: row.title ?? '', action: row.action, itemKind: row.item_kind, status: row.status, errorCode: row.error_code, origin: row.origin,
      targetMessageId: row.target_message_id }));
  }

  /** The title of one chat for a pending card (the `list_targets` name); empty when the chat has no name or is missing. */
  async getChatTitle(accountId: string, chatType: string, chatId: string): Promise<string> {
    return (await this.getChat(accountId, chatType, chatId))?.title ?? '';
  }
}

/** One chat of the settings page list. `level` is null when the chat has no level of its own. */
export interface OfficialLineUiChat {
  chatType: OfficialLineChatType;
  chatId: string;
  title: string;
  unreadCount: number;
  /** ISO time; null when the chat has no stored message. */
  latestMessageAt: string | null;
  level: OfficialLineLevel | null;
  isAgentChat: boolean;
}

/** One send log row of the settings page. */
export interface OfficialLineUiSend {
  sendId: string;
  createdAt: string;
  chatType: OfficialLineChatType;
  chatId: string;
  title: string;
  action: OfficialLineAction;
  itemKind: OfficialLineItemKind;
  status: OfficialLineSendStatus;
  errorCode: string | null;
  origin: OfficialLineOrigin;
  targetMessageId: string | null;
}

/**
 * SQL boolean expression: the chat (type and id expressions) is an Agent chat. `admin` is the SQL text of the Primary Admin account id
 * parameter. One definition for `isAgentChat` and for the chat list, so the flag of the list and the refusal of the tools never differ.
 */
function agentChatSql(admin: string, type: string, id: string): string {
  return `EXISTS (
         SELECT 1 FROM line_accounts agent
          WHERE agent.product_role = 'AGENT'
            AND ((${type} = 'direct' AND agent.own_mid IS NOT NULL AND ${id} = agent.own_mid)
              OR (${type} IN ('group', 'room') AND (
                    EXISTS (SELECT 1 FROM conversations ac
                             WHERE ac.account_id = agent.account_id AND ac.chat_type = ${type} AND ac.chat_id = ${id})
                    OR (agent.own_mid IS NOT NULL AND EXISTS (
                          SELECT 1 FROM conversation_members acm
                           WHERE acm.account_id IN (agent.account_id, ${admin}) AND acm.chat_type = ${type} AND acm.chat_id = ${id}
                             AND acm.member_id = agent.own_mid)))))
       )`;
}
