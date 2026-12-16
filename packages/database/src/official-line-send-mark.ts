// The send mark of the official LINE path (docs/architecture/official-line-control.md, Log).
// Before the UIA action of an item, Main writes a row of official_line_send_expectations. The external monitor ingest of the Primary Admin
// account calls matchOfficialLineSend for each new message of the own MID; a match writes official_line_send_confirmations in the same transaction.
// The text of an item is kept as its SHA-256 only. Nothing here writes a text or a hash to a log.
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';

/** The window between the send and the message time of LINE (the time of the message itself, not the time of the ingest). */
export const OFFICIAL_LINE_SEND_MATCH_WINDOW_MINUTES = 10;
/** The expectation is written before the message exists; a small clock difference between this computer and LINE is allowed. */
export const OFFICIAL_LINE_SEND_MATCH_SKEW_SECONDS = 60;

/**
 * SHA-256 (hex) of a text after a light normalization (line breaks, outer white space). The send flow hashes the text that it pastes, after the
 * mention expansion; the ingest hashes the stored text with the same function. The two sides must use this one function.
 */
export function officialLineSendTextHash(text: string): string {
  return createHash('sha256').update(text.replace(/\r\n?/g, '\n').trim(), 'utf8').digest('hex');
}

/** The kind of an expectation that a stored message kind can match; null when the kind is never sent by the official LINE path. */
export function officialLineSendKindOf(storedKind: string): 'text' | 'image' | 'file' | null {
  if (storedKind === 'text') return 'text';
  if (storedKind === 'image') return 'image';
  // LINE stores a video or an audio file that was sent as a file under its own kind.
  if (storedKind === 'file' || storedKind === 'video' || storedKind === 'audio') return 'file';
  return null;
}

/**
 * SQL condition: the stored message of the alias is a message that the official LINE path sent (it has a confirmation row).
 * `messageIdColumn` is the message id column of the alias (for example `m.message_id`).
 */
export const officialLineSentCondition = (messageIdColumn: string): string =>
  `EXISTS (SELECT 1 FROM official_line_send_confirmations olc WHERE olc.message_id = ${messageIdColumn})`;

/**
 * SQL scalar subquery for a select list over `messages m`: the caller of the send that is confirmed for the message, or NULL.
 * The `agent_jobs` row gives the request id of a schedule job (`schedule:<scheduleId>:<slot>`).
 */
export const OFFICIAL_LINE_SENT_SELECT_SQL = `(SELECT jsonb_build_object('principalId', e.principal_id, 'origin', e.origin, 'jobId', e.job_id,
    'requestId', j.source_request_id)
  FROM official_line_send_confirmations oc
  JOIN official_line_send_expectations e ON e.send_id = oc.send_id AND e.account_id = m.account_id
  LEFT JOIN agent_jobs j ON j.job_id::text = e.job_id
  WHERE oc.message_id = m.message_id LIMIT 1)`;

export interface OfficialLineSentRowData { principalId: string; origin: string; jobId: string | null; requestId: string | null }
const SCHEDULE_REQUEST_ID = /^schedule:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):/i;

/** The `officialLineSent` value of a read tool row: the source, and the schedule id, task id or job id that applies. Undefined without a confirmation. */
export function officialLineSentOf(row: OfficialLineSentRowData | null | undefined):
  { source: 'primary_admin' | 'ui' | 'schedule' | 'task' | 'external_client' | 'acp_bot'; scheduleId?: string; taskId?: string; jobId?: string } | undefined {
  if (!row) return undefined;
  const jobId = row.jobId ? { jobId: row.jobId } : {};
  if (row.origin === 'ui') return { source: 'ui', ...jobId };
  if (row.origin === 'external_client') return { source: 'external_client' };
  if (row.origin === 'acp_bot') return { source: 'acp_bot' };
  if (row.principalId === 'internal:schedule') {
    const scheduleId = row.requestId ? SCHEDULE_REQUEST_ID.exec(row.requestId)?.[1] : undefined;
    return { source: 'schedule', ...(scheduleId ? { scheduleId } : {}), ...jobId };
  }
  if (row.principalId.startsWith('internal:task:')) return { source: 'task', taskId: row.principalId.slice('internal:task:'.length), ...jobId };
  return { source: 'primary_admin', ...jobId };
}

export interface OfficialLineSendMatchInput {
  accountId: string;
  chatType: string;
  chatId: string;
  /** The stored kind of the message. */
  kind: string;
  /** The stored text (null for a kind without text). */
  text: string | null;
  messageId: string;
  /** The own time of the message (ISO). */
  sentAt: string;
}

/**
 * Inside the ingest transaction: the earliest expectation of the same account, chat and kind (a text: the same SHA-256 first, then any text) whose item
 * is not `failed`, that was written up to 10 minutes before the message time and has no confirmation yet. A match writes the confirmation.
 * The caller has already checked that the sender is the own MID of the account. Returns true when the message is now confirmed.
 */
export async function matchOfficialLineSend(client: PoolClient, input: OfficialLineSendMatchInput): Promise<boolean> {
  const kind = officialLineSendKindOf(input.kind);
  if (kind === null) return false;
  if (kind === 'text' && (input.text === null || input.text.trim() === '')) return false;
  const hash = kind === 'text' ? officialLineSendTextHash(input.text!) : null;
  const sentAt = Date.parse(input.sentAt);
  if (!Number.isFinite(sentAt)) return false;
  // The select waits for the short lock of a settle write on the same row (no SKIP LOCKED: a skipped row would leave the message without a mark).
  // When another transaction confirmed the chosen send first, the insert writes no row: the select runs once more without that send.
  const skipped: string[] = [];
  // A text first looks for the same SHA-256. When none fits (LINE can store the text in another form, for example with a mention), the
  // earliest open text expectation of the same chat in the same window matches, without the hash.
  for (const wantedHash of kind === 'text' ? [hash, null] : [null]) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const found = await client.query<{ send_id: string }>(
        `SELECT e.send_id FROM official_line_send_expectations e
          WHERE e.account_id = $1 AND e.chat_type = $2 AND e.chat_id = $3 AND e.kind = $4
            AND ($5::text IS NULL OR e.content_sha256 = $5)
            AND (e.outcome IS NULL OR e.outcome IN ('sent', 'unknown'))
            AND e.created_at >= to_timestamp($6::double precision / 1000.0) - make_interval(mins => $7)
            AND e.created_at <= to_timestamp($6::double precision / 1000.0) + make_interval(secs => $8)
            AND NOT (e.send_id = ANY($9::uuid[]))
            AND NOT EXISTS (SELECT 1 FROM official_line_send_confirmations c WHERE c.send_id = e.send_id)
          ORDER BY e.created_at, e.send_id LIMIT 1 FOR UPDATE OF e`,
        [input.accountId, input.chatType, input.chatId, kind, wantedHash, sentAt, OFFICIAL_LINE_SEND_MATCH_WINDOW_MINUTES, OFFICIAL_LINE_SEND_MATCH_SKEW_SECONDS, skipped]);
      const sendId = found.rows[0]?.send_id;
      if (!sendId) break;
      const written = await client.query(
        'INSERT INTO official_line_send_confirmations (send_id, message_id) VALUES ($1, $2) ON CONFLICT (send_id) DO NOTHING', [sendId, input.messageId]);
      if (written.rowCount === 1) return true;
      skipped.push(sendId);
    }
  }
  return false;
}
