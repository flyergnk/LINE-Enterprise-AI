import { mkdir, readdir, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { AGENT_ATTACHMENT_LIMITS, redactForAgent, type AgentProvider } from '@line-agent/contracts';
import { PEER_CONTACT_JOIN, SENDER_CONTACT_JOIN, SENDER_NAME_SQL, parseLineStickerDescriptor } from '@line-agent/database';
import { renderTurnPrompt } from './conversation/turn-prompt.js';
import { parseAgentPromptPrefix } from './trigger-router.js';

/** The text of a stored Turn message as the Agent saw it at the first prompt: the `/agent <provider>` prefix is not a part of what the person said. */
const withoutAgentPrefix = (kind: string, text: string | null): string | null =>
  kind === 'text' && text !== null ? (parseAgentPromptPrefix(text)?.prompt ?? text) : text;
import { COPY_VERIFY_FAILED, assertWithin, copyReadyFile, humanSize, jobDirectory, removeJobAttachments, type ResolvedAttachment } from './agent-attachments.js';

/**
 * Reply context of a LINE job. When the trigger message replies to an earlier message, the run request names the
 * quoted message and carries its ready files. Run request only: the stored job prompt does not change.
 */
export interface ReplyContextInput {
  jobId: string;
  accountId: string;
  chatType: string;
  chatId: string;
  messageId: string;
  workspacePath: string;
  provider: AgentProvider;
  /** Held messages of the same turn that have no job (image, file and so on), in message order. They get a text section and their files. */
  turnMessageIds?: readonly string[];
  /** Aborts when the job is cancelled or the service closes. The download wait stops at once, and no file is copied after an abort. */
  signal?: AbortSignal;
  /**
   * The Turn of a job made from a conversation Turn (agent_jobs.turn_id). The messages come from conversation_messages, not from the caller.
   * `attachCurrent`: add the files and details of the messages of this Turn, and the carried points of the previous Turn.
   * `earlier`: add the earlier Turns of the same Session under the heading 「先前的對話」 (a fresh provider session). Replaces turnMessageIds.
   */
  turn?: { turnId: string; attachCurrent: boolean; earlier: boolean;
    /**
     * With `attachCurrent` false: the continuation resumes a provider session (this provider and generation). Only the Turn messages (message_id and
     * version) that no earlier job of the Turn supplied on that provider session (job_supplied_messages) get their files and details. No time is compared.
     */
    onlyUnsupplied?: { provider: string; generation: number } | null;
    /** Add the text of this Turn from its stored messages (same rendering as the job prompt of the Turn). For a continuation job on a fresh session, whose job prompt is an instruction. */
    includeText?: boolean };
}
export interface ReplyContext {
  section: string;
  files: ResolvedAttachment[];
  /** Attachments of the context that the automatic download path still owns after the wait (system login only; see ownedByAutomaticPath). The job waits for them (download-complete continuation). */
  pendingAttachmentIds?: string[];
}
export type ReplyContextResolver = (input: ReplyContextInput) => Promise<ReplyContext | null>;

export interface ReplyContextDatabase {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  query(text: string, values?: unknown[]): Promise<{ rows: any[] }>;
}
export interface ReplyContextDependencies {
  database: ReplyContextDatabase;
  /** The only way to get a stored file path. This module never builds one. */
  /** Longest wait in total for the files that the automatic download path owns. Default REPLY_DOWNLOAD_WAIT_MS. Test override. */
  downloadWaitMs?: number;
  /** The resident option attachmentAutoAttemptLimit (the same value that the settled rule of the attachment waits gets). Default 3. */
  attemptLimit?: () => number;
  attachments: {
    resolveReadyPath(attachmentId: string): Promise<string | null>;
    /** The automatic download path (never the manual one). Resolves true when the file is stored. */
    downloadById?(attachmentId: string, signal?: AbortSignal): Promise<boolean>;
  };
}

export const REPLY_TEXT_LIMIT = 2000;
export const REPLY_NESTED_TEXT_LIMIT = 300;
export const REPLY_DETAIL_LIMIT = 500;
export const REPLY_DOWNLOAD_WAIT_MS = 30_000;
/** The wait for the files of the quoted message and of the earlier Turns. It is a part of the 30 s wait, never more. */
export const REPLY_QUOTED_DOWNLOAD_WAIT_MS = 5_000;
/** How often the wait reads the rows again. */
export const REPLY_DOWNLOAD_POLL_MS = 1_000;
const TURN_HEADER = '\n\n---\n同一輪對話中，對方還傳了以下沒有文字指令的訊息（依時間順序）：\n';
const TURN_FILES_HEADER = '\n\n---\n這一輪訊息的附件與內容（依訊息順序）：\n';
const TURN_TEXT_HEADER = '\n\n---\n這一輪對方傳的訊息（依時間順序）：\n';
const EARLIER_HEADER = '\n\n---\n先前的對話：\n';
const CARRIED_HEADER = '\n\n---\n未完成項目（上一輪沒有回覆的要點）：\n';
/** Limits of the earlier Turns that a fresh provider session gets (design 12-b): Turns, characters and files. */
export const EARLIER_TURN_LIMITS = { turns: 12, characters: 6000, files: 10 } as const;
/** The separator between two earlier Turns, and the longest note after a file label ("未附上：" and the longest reason). */
const EARLIER_SEPARATOR = '\n---\n';
/** 16 for the longest reason, plus 52 for the id suffix "（attachmentId: <uuid>）". */
const EARLIER_FILE_NOTE_MAX = 16 + 52;
const EARLIER_FILES_SKIPPED = '未附上：超過先前對話的附件上限';
const MISSING_LINE ='（被回覆的訊息不在系統紀錄中）';
const HEADER = '\n\n---\n這則訊息是在回覆以下訊息：\n';
const KIND_LABELS: Record<string, string> = { image: '圖片', video: '影片', audio: '語音', file: '檔案', sticker: '貼圖' };

interface QuotedRow {
  sender_name: string | null; kind: string; text_content: string | null; occurred_at: Date | string; withdrawn: boolean | null;
  reply_to_message_id: string | null; content: Record<string, unknown> | null; raw: unknown;
}
interface AttachmentRow {
  attachment_id: string; kind: string; name: string | null; status: string; size_bytes: string | number | null; sha256: string | null; error: string | null; system_login: boolean;
  /** Failed attempts so far, and whether retry_after is infinity (no automatic retry). Both come from the same SELECT as the status. */
  retry_count: string | number | null; retry_infinite: boolean | null;
  /** True when expires_at is in the past (compared in SQL with now()). */
  past_expiry: boolean | null;
}

const kindLabel = (kind: string): string => `[${KIND_LABELS[kind] ?? kind}]`;

/** "M/D HH:mm" in Asia/Taipei. */
export function formatReplyTime(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '時間不明';
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(date);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('month')}/${part('day')} ${part('hour')}:${part('minute')}`;
}

function quotedBody(row: QuotedRow, limit = REPLY_TEXT_LIMIT): string {
  const text = redactForAgent(row.text_content ?? '');
  const body = text.length === 0 ? kindLabel(row.kind) : text.length > limit ? `${text.slice(0, limit)}…` : text;
  return row.withdrawn ? `${body}（已收回）` : body;
}

const oneLine = (value: string): string => {
  // Content strings and attachment names go to the Agent: the secret rules apply before the length cut.
  const text = redactForAgent(value).replace(/\s+/g, ' ').trim();
  return text.length > REPLY_DETAIL_LIMIT ? `${text.slice(0, REPLY_DETAIL_LIMIT)}…` : text;
};
const str = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? oneLine(value) : null);
function duration(ms: number): string {
  const total = Math.floor(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** One detail line from the stored content and sticker data of the quoted message, or null. Nothing is downloaded. */
export function contentDetail(row: Pick<QuotedRow, 'kind' | 'content' | 'raw'>): string | null {
  if (row.kind === 'sticker') {
    // The full alt text is redacted first (oneLine), then cut.
    const sticker = parseLineStickerDescriptor(row.raw, { fullAltText: true });
    return sticker ? `貼圖：${sticker.altText ? oneLine(sticker.altText) : '無文字'}（STKID ${sticker.stickerId}）` : null;
  }
  const content = row.content;
  if (!content || typeof content.type !== 'string') return null;
  switch (content.type) {
    case 'location': {
      const place = [str(content.title), str(content.address)].filter((part): part is string => part !== null).join(' / ');
      const lat = content.latitude; const lng = content.longitude;
      const point = typeof lat === 'number' && typeof lng === 'number' ? `（${lat}, ${lng}）` : '';
      return place || point ? `位置：${place}${point}` : null;
    }
    case 'contact': { const name = str(content.displayName); return name ? `聯絡人名片：${name}` : null; }
    case 'rich': { const alt = str(content.altText); return alt ? `替代文字：${alt}` : null; }
    case 'media': return typeof content.durationMs === 'number' ? `長度：${duration(content.durationMs)}` : null;
    case 'event': { const text = str(content.text); return text ? `事件：${text}` : null; }
    case 'unsupported': { const text = str(content.fallbackText); return text ? `不支援的內容：${text}` : null; }
    default: return null;
  }
}

/** "[圖片] name（size）" with the parts that are known. */
const fileLabel = (row: AttachmentRow, name: string | null, size: number | null): string =>
  `${kindLabel(row.kind)}${name ? ` ${oneLine(name)}` : ''}${size !== null && Number.isFinite(size) ? `（${humanSize(size)}）` : ''}`;

/** The reason of a row that is not ready and that the automatic download path does not own. A row that it owns has its own line (see ownedLine). */
const notReadyReason = (row: AttachmentRow): string => {
  if (row.status === 'queued' && row.error === 'EXTERNAL_SOURCE_DOWNLOAD_UNAVAILABLE') return '外部監控來源無法下載';
  return '尚未下載';
};

/**
 * The ONE rule for "the automatic download path still owns this row". It is the exact complement of the settled rule of
 * listSettledAttachmentWaits (packages/database/src/agent-attachment-waits.ts): a row is settled when it is ready, expired, or failed with
 * `retry_count >= limit` or `retry_after = infinity`. The owned rows are the system-login rows that are queued, downloading, or failed with
 * `retry_count < limit` and `retry_after` not infinity, and whose error is not EXTERNAL_SOURCE_DOWNLOAD_UNAVAILABLE.
 * A row whose `expires_at` is in the past (`past_expiry`, tested in SQL) is settled, so it is never owned (the settled rule has the same test).
 * `limit` is the resident option attachmentAutoAttemptLimit, the value that the settled rule gets from the agent service.
 */
const ownedByAutomaticPath = (row: AttachmentRow, limit: number): boolean =>
  row.system_login && row.error !== 'EXTERNAL_SOURCE_DOWNLOAD_UNAVAILABLE' && row.past_expiry !== true
  && (row.status === 'queued' || row.status === 'downloading'
    || (row.status === 'failed' && Number(row.retry_count ?? 0) < limit && row.retry_infinite !== true));

/** The prompt line of a row that the automatic path still owns after the wait. The download-complete continuation delivers the file. */
const OWNED_NOTE = '下載中：下載完成後系統會自動通知你接續處理，不要請對方重傳';

const VERIFY_FAILED = COPY_VERIFY_FAILED;

const QUOTED_SQL = `SELECT ${SENDER_NAME_SQL} AS sender_name, m.kind, m.text_content, m.occurred_at, m.reply_to_message_id, m.content, m.raw,
     (COALESCE(m.content->>'type', '') = 'unsent' OR m.raw ? 'sourceDeleted') AS withdrawn
   FROM messages m
   LEFT JOIN line_accounts la ON la.account_id = m.account_id
   LEFT JOIN conversations c ON c.account_id = m.account_id AND c.chat_type = m.chat_type AND c.chat_id = m.chat_id
   LEFT JOIN conversation_members cm ON cm.account_id = m.account_id AND cm.chat_type = m.chat_type
     AND cm.chat_id = m.chat_id AND cm.member_id = m.sender_id
   ${SENDER_CONTACT_JOIN}
   ${PEER_CONTACT_JOIN}
   WHERE m.account_id=$1 AND m.chat_type=$2 AND m.chat_id=$3 AND m.message_id=$4`;

const ATTACHMENTS_SQL = `SELECT a.attachment_id, a.kind, a.name, a.status, a.size_bytes, a.sha256, a.error, a.retry_count,
     COALESCE(a.retry_after = 'infinity'::timestamptz, false) AS retry_infinite, COALESCE(a.expires_at <= now(), false) AS past_expiry,
     (COALESCE(la.connection_mode, 'SYSTEM_LOGIN') = 'SYSTEM_LOGIN') AS system_login
   FROM attachments a LEFT JOIN line_accounts la ON la.account_id = a.account_id
   WHERE a.account_id=$1 AND a.chat_type=$2 AND a.chat_id=$3 AND a.message_id=$4 ORDER BY a.created_at, a.attachment_id`;

/** The ready attachments that a download-complete continuation job delivers (by id, scoped to the account and chat of the job). */
const WAITED_ATTACHMENTS_SQL = `SELECT a.attachment_id, a.kind, a.name, a.status, a.size_bytes, a.sha256, a.error, a.retry_count,
     COALESCE(a.retry_after = 'infinity'::timestamptz, false) AS retry_infinite, COALESCE(a.expires_at <= now(), false) AS past_expiry,
     (COALESCE(la.connection_mode, 'SYSTEM_LOGIN') = 'SYSTEM_LOGIN') AS system_login
   FROM attachments a LEFT JOIN line_accounts la ON la.account_id = a.account_id
   WHERE a.account_id=$1 AND a.chat_type=$2 AND a.chat_id=$3 AND a.attachment_id = ANY($4::uuid[]) AND a.status = 'ready'
   ORDER BY a.created_at, a.attachment_id`;
const WAITED_HEADER = '\n\n---\n下載完成的檔案：\n';

export function createReplyContextResolver(dependencies: ReplyContextDependencies): ReplyContextResolver {
  const { database, attachments } = dependencies;
  return async (input) => {
    const source = (await database.query(
      'SELECT reply_to_message_id FROM messages WHERE account_id=$1 AND chat_type=$2 AND chat_id=$3 AND message_id=$4',
      [input.accountId, input.chatType, input.chatId, input.messageId])).rows[0] as { reply_to_message_id: string | null } | undefined;
    const quotedId = source?.reply_to_message_id;
    const turn = input.turn;
    const turnIds = turn ? [] : input.turnMessageIds ?? [];
    // A download-complete continuation job names the attachments that it delivers (agent_attachment_waits.continuation_job_id).
    const waitedIds = (await database.query('SELECT attachment_id FROM agent_attachment_waits WHERE continuation_job_id=$1 ORDER BY registered_at, attachment_id', [input.jobId]))
      .rows.map((row: { attachment_id: string }) => row.attachment_id);
    if (!quotedId && turnIds.length === 0 && !turn && waitedIds.length === 0) return null;
    // A Turn job reads its messages from the Turn (conversation_messages), in occurred_at order.
    // `position` is the place of the message in the whole Turn, so a label ("第 n 則") is the same when only the unseen messages are listed.
    const currentIds: Array<{ messageId: string; position: number }> = [];
    if (turn && (turn.attachCurrent || turn.onlyUnsupplied)) {
      const stored = (await database.query('SELECT message_id, version FROM conversation_messages WHERE turn_id=$1 ORDER BY occurred_at, message_id', [turn.turnId]))
        .rows as Array<{ message_id: string; version: string | number }>;
      // A continuation that resumes the session: the Turn messages that an earlier job of the Turn already gave to this provider session are not
      // attached again (job_supplied_messages: message_id and version). A message that joined later, or has another version, is attached.
      const supplied = new Set<string>();
      if (!turn.attachCurrent && turn.onlyUnsupplied) {
        const rows = (await database.query(
          `SELECT s.message_id, s.version FROM job_supplied_messages s JOIN agent_jobs j ON j.job_id = s.job_id
            WHERE j.turn_id = $1 AND j.provider = $2 AND j.generation = $3 AND j.job_id <> $4`,
          [turn.turnId, turn.onlyUnsupplied.provider, turn.onlyUnsupplied.generation, input.jobId])).rows as Array<{ message_id: string; version: string | number }>;
        for (const row of rows) supplied.add(`${row.message_id}:${Number(row.version)}`);
      }
      stored.forEach((row, position) => {
        if (turn.attachCurrent || !supplied.has(`${row.message_id}:${Number(row.version)}`)) currentIds.push({ messageId: row.message_id, position });
      });
    }

    // Every lookup is scoped to the account and chat of the trigger message.
    const fetchMessage = async (messageId: string): Promise<QuotedRow | undefined> =>
      (await database.query(QUOTED_SQL, [input.accountId, input.chatType, input.chatId, messageId])).rows[0] as QuotedRow | undefined;
    const senderOf = (row: QuotedRow) => row.sender_name?.trim() || '未知成員';
    const quoted = quotedId ? await fetchMessage(quotedId) : undefined;

    // One group for the quoted message and one for each turn message. Each group has its text lines and its attachment rows.
    interface Group { messageId: string; lines: string[]; rows: AttachmentRow[]; label?: string; maxRows?: number; attachmentIds?: readonly string[] }
    const quotedGroup: Group = { messageId: quotedId ?? '', lines: [], rows: [] };
    if (quoted) {
      quotedGroup.lines.push(`[${senderOf(quoted)}] ${formatReplyTime(quoted.occurred_at)}：${quotedBody(quoted)}`);
      const detail = contentDetail(quoted);
      if (detail) quotedGroup.lines.push(detail);
      // One level only: the message that the quoted message replied to. No files and no further levels.
      if (quoted.reply_to_message_id) {
        const parent = await fetchMessage(quoted.reply_to_message_id).catch(() => undefined);
        if (parent) quotedGroup.lines.push(`（該訊息回覆了：[${senderOf(parent)}] ${formatReplyTime(parent.occurred_at)}：${quotedBody(parent, REPLY_NESTED_TEXT_LIMIT)}）`);
      }
    } else if (quotedId) quotedGroup.lines.push(MISSING_LINE);

    const turnGroups: Group[] = [];
    for (const turnId of turnIds) {
      if (turnId === input.messageId) continue;
      const row = await fetchMessage(turnId).catch(() => undefined);
      if (!row) continue;
      const group: Group = { messageId: turnId, lines: [`[${senderOf(row)}] ${formatReplyTime(row.occurred_at)}：${quotedBody(row)}`], rows: [] };
      const turnDetail = contentDetail(row);
      if (turnDetail) group.lines.push(turnDetail);
      turnGroups.push(group);
    }
    for (const { messageId, position } of currentIds) {
      const row = await fetchMessage(messageId).catch(() => undefined);
      const group: Group = { messageId, lines: [], rows: [], label: `第 ${position + 1} 則` };
      const detail = row ? contentDetail(row) : null;
      if (detail) group.lines.push(detail);
      turnGroups.push(group);
    }

    const readRows = async (messageId: string) => (await database.query(ATTACHMENTS_SQL, [input.accountId, input.chatType, input.chatId, messageId])).rows as AttachmentRow[];

    // The earlier Turns of the Session: newest first until a limit, shown oldest first. Each message keeps its text line and its file lines.
    const earlierTurns: Array<{ groups: Group[]; reply: string | null }> = [];
    if (turn?.earlier) {
      const earlierRows = (await database.query(
        `SELECT t.turn_id FROM conversation_turns t JOIN conversation_turns c ON c.turn_id = $1
         WHERE t.session_id = c.session_id AND t.created_at < c.created_at ORDER BY t.created_at DESC, t.turn_id LIMIT $2`,
        [turn.turnId, EARLIER_TURN_LIMITS.turns])).rows as Array<{ turn_id: string }>;
      // The 6000 characters count the whole section: the heading, the separators, the messages, the replies and the file lines
      // (each file line is counted with its longest form, so the section never goes over the limit).
      let used = EARLIER_HEADER.length;
      let filesUsed = 0;
      for (const earlier of earlierRows) {
        const messages = (await database.query(
          `SELECT cm.message_id, m.kind, m.text_content FROM conversation_messages cm
           JOIN messages m ON m.account_id = cm.account_id AND m.message_id = cm.message_id
           WHERE cm.turn_id = $1 ORDER BY cm.occurred_at, cm.message_id`, [earlier.turn_id])).rows as Array<{ message_id: string; kind: string; text_content: string | null }>;
        // The reply text of the Turn: the final text of its completed jobs, the same place that the transcript preamble reads.
        // A job without a completed final text (failed, cancelled, interrupted) gives the segments that LINE confirmed (interim_text events:
        // interim text and reply_item answers). A segment that a final text of the Turn already holds is not repeated.
        const replyJobs = (await database.query(
          `SELECT j.job_id, o.final_text FROM agent_jobs j
           LEFT JOIN agent_outputs o ON o.job_id = j.job_id AND j.status = 'completed'
           WHERE j.turn_id = $1 AND j.folded_into IS NULL ORDER BY j.created_at, j.queue_position`, [earlier.turn_id])).rows as Array<{ job_id: string; final_text: string | null }>;
        const finals = replyJobs.flatMap((replyJob) => replyJob.final_text ? [replyJob.final_text] : []);
        const replies: Array<{ final_text: string }> = [];
        for (const replyJob of replyJobs) {
          if (replyJob.final_text) { replies.push({ final_text: replyJob.final_text }); continue; }
          const segments = (await database.query(
            "SELECT event->>'text' AS text FROM agent_events WHERE job_id = $1 AND event->>'type' = 'interim_text' ORDER BY event_id", [replyJob.job_id])).rows as Array<{ text: string | null }>;
          for (const segment of segments) {
            const text = segment.text?.trim();
            if (text && !finals.some((final) => final.includes(text))) replies.push({ final_text: text });
          }
        }
        const first = earlierTurns.length === 0;
        const budget = { room: EARLIER_TURN_LIMITS.characters - used - (first ? 0 : EARLIER_SEPARATOR.length), truncated: false };
        let draftFiles = 0;
        let stopFiles = false;
        const fit = (line: string): string => {
          const cost = line.length + 1;
          if (cost <= budget.room) { budget.room -= cost; return line; }
          budget.truncated = true;
          const kept = budget.room > 2 ? `${line.slice(0, budget.room - 2)}…` : '';
          budget.room -= kept ? kept.length + 1 : 0;
          return kept;
        };
        const groupsOfTurn: Group[] = [];
        for (const message of messages) {
          const line = fit(renderTurnPrompt([{ kind: message.kind, text: withoutAgentPrefix(message.kind, message.text_content) }]));
          const group: Group = { messageId: message.message_id, lines: line ? [line] : [], rows: [], maxRows: 0 };
          const rows = await readRows(message.message_id);
          for (const row of rows) {
            const size = row.size_bytes === null || row.size_bytes === undefined ? null : Number(row.size_bytes);
            const cost = fileLabel(row, row.name, size).length + EARLIER_FILE_NOTE_MAX + 1;
            if (stopFiles || filesUsed + draftFiles >= EARLIER_TURN_LIMITS.files) {
              // A file after the first refused one, or after the file limit: one notice when it fits, else nothing.
              stopFiles = true;
              if (EARLIER_FILES_SKIPPED.length + 1 <= budget.room) { budget.room -= EARLIER_FILES_SKIPPED.length + 1; group.lines.push(EARLIER_FILES_SKIPPED); } else budget.truncated = true;
              continue;
            }
            if (cost > budget.room) { stopFiles = true; budget.truncated = true; continue; }
            budget.room -= cost;
            draftFiles += 1;
            group.maxRows = (group.maxRows ?? 0) + 1;
          }
          groupsOfTurn.push(group);
        }
        const replyText = replies.map((reply) => reply.final_text.replace(/\s+/g, ' ').trim()).filter((text) => text.length > 0).join(' ');
        const reply = replyText ? fit(`回覆：${replyText}`) : '';
        // An older Turn that does not fit whole is dropped. The newest Turn is kept cut when it alone is too long.
        if (budget.truncated && !first) break;
        earlierTurns.push({ groups: groupsOfTurn, reply: reply || null });
        used = EARLIER_TURN_LIMITS.characters - budget.room;
        filesUsed += draftFiles;
        if (budget.truncated) break;
      }
      earlierTurns.reverse();
    }
    const carried: Array<{ text: string; reason: string | null }> = turn?.attachCurrent
      ? (await database.query(
        `SELECT i.text, i.reason FROM conversation_reply_items i JOIN agent_jobs j ON j.job_id = i.job_id
         WHERE i.status = 'carried' AND j.turn_id = (
           SELECT p.turn_id FROM conversation_turns p JOIN conversation_turns c ON c.turn_id = $1
           WHERE p.session_id = c.session_id AND p.created_at < c.created_at ORDER BY p.created_at DESC LIMIT 1)
         ORDER BY i.created_at, i.seq`, [turn.turnId])).rows : [];
    // The text of this Turn from its stored messages, rendered like the job prompt of the Turn (renderTurnPrompt).
    let currentText = '';
    if (turn?.includeText) {
      const stored = (await database.query(
        `SELECT m.kind, m.text_content,
           (SELECT a.name FROM attachments a WHERE a.account_id = m.account_id AND a.message_id = m.message_id ORDER BY a.created_at, a.attachment_id LIMIT 1) AS attachment_name
         FROM conversation_messages cm JOIN messages m ON m.account_id = cm.account_id AND m.message_id = cm.message_id
         WHERE cm.turn_id = $1 ORDER BY cm.occurred_at, cm.message_id`, [turn.turnId])).rows as Array<{ kind: string; text_content: string | null; attachment_name: string | null }>;
      const stalled = (await database.query('SELECT stalled FROM conversation_turns WHERE turn_id = $1', [turn.turnId])).rows[0]?.stalled === true;
      currentText = renderTurnPrompt(stored.map((message) => ({ kind: message.kind, text: withoutAgentPrefix(message.kind, message.text_content), attachmentName: message.attachment_name })), { stalled });
    }
    const waitedGroup: Group = { messageId: '', lines: [], rows: [], attachmentIds: waitedIds };
    const groups: Group[] = [...(quotedId ? [quotedGroup] : []), ...turnGroups, ...earlierTurns.flatMap((earlier) => earlier.groups), ...(waitedIds.length > 0 ? [waitedGroup] : [])];

    const loadRows = async (group: Group) => group.attachmentIds
      ? (await database.query(WAITED_ATTACHMENTS_SQL, [input.accountId, input.chatType, input.chatId, [...group.attachmentIds]])).rows as AttachmentRow[]
      : (await readRows(group.messageId)).slice(0, group.maxRows ?? Number.POSITIVE_INFINITY);
    for (const group of groups) group.rows = await loadRows(group);
    const limit = dependencies.attemptLimit?.() ?? 3;
    // The groups of old messages: the quoted message and the earlier Turns. All other groups hold the current messages
    // (current Turn, turnMessageIds, and the waited group of a download-complete continuation).
    const oldGroups = new Set<Group>([quotedGroup, ...earlierTurns.flatMap((earlier) => earlier.groups)]);
    const owned = () => groups.flatMap((group) => group.rows.filter((row) => ownedByAutomaticPath(row, limit)));
    // The rows that the wait counts: a row of a current group for the whole wait, a row of an old group for the first REPLY_QUOTED_DOWNLOAD_WAIT_MS only.
    // A row whose downloadById call resolved false while the row is still queued: the claim was refused (worker unavailable, account paused,
    // block reason). It stops counting for the wait. A failed row with a future retry_after keeps counting: the worker retry can make it ready.
    const refused = new Set<string>();
    const counted = (oldCounts: boolean) => groups.flatMap((group) => (oldCounts || !oldGroups.has(group))
      ? group.rows.filter((row) => ownedByAutomaticPath(row, limit) && !(row.status === 'queued' && refused.has(row.attachment_id))) : []);
    const pending = owned();
    const jobSignal = input.signal;
    if (pending.length > 0 && attachments.downloadById && !jobSignal?.aborted) {
      // One poll loop. It calls downloadById once for each owned row and reads the rows again every poll. It ends when no counted row is owned
      // (ready, expired, or failed with no retry left), when REPLY_DOWNLOAD_WAIT_MS pass, or at once when the job signal aborts.
      // An old row stops counting after REPLY_QUOTED_DOWNLOAD_WAIT_MS.
      const waitMs = dependencies.downloadWaitMs ?? REPLY_DOWNLOAD_WAIT_MS;
      const oldWaitMs = Math.min(REPLY_QUOTED_DOWNLOAD_WAIT_MS, waitMs);
      const pollMs = Math.max(1, Math.min(REPLY_DOWNLOAD_POLL_MS, waitMs));
      const startedAt = Date.now();
      const deadline = startedAt + waitMs;
      const withJob = (wait: AbortSignal): AbortSignal => jobSignal ? AbortSignal.any([wait, jobSignal]) : wait;
      const signal = withJob(AbortSignal.timeout(waitMs));
      const oldSignal = withJob(AbortSignal.timeout(oldWaitMs));
      const oldRows = new Set<AttachmentRow>(groups.flatMap((group) => oldGroups.has(group) ? group.rows : []));
      let kicksDone = false;
      const kicks = Promise.allSettled(pending.map((row) => Promise.resolve(attachments.downloadById!(row.attachment_id, oldRows.has(row) ? oldSignal : signal))
        .then((stored) => { if (!stored) refused.add(row.attachment_id); }))).then(() => { kicksDone = true; });
      let wake: () => void = () => undefined;
      const aborted = new Promise<void>((resolve) => { wake = resolve; });
      jobSignal?.addEventListener('abort', wake, { once: true });
      try {
        for (;;) {
          const remaining = deadline - Date.now();
          if (remaining <= 0 || jobSignal?.aborted) break;
          let timer: ReturnType<typeof setTimeout> | undefined;
          const sleep = new Promise<void>((resolve) => { timer = setTimeout(resolve, Math.min(pollMs, remaining)); });
          await Promise.race([kicksDone ? sleep : Promise.race([sleep, kicks]), aborted]);
          clearTimeout(timer);
          if (jobSignal?.aborted) break;
          for (const group of groups) group.rows = await loadRows(group);
          if (counted(Date.now() - startedAt < oldWaitMs).length === 0) break;
        }
      } finally { jobSignal?.removeEventListener('abort', wake); }
    }
    // A cancelled job or a closing service starts no copy step. The job start handles the cancel (the last check before the provider launch).
    if (input.signal?.aborted) return null;

    const files: ResolvedAttachment[] = [];
    if (groups.some((group) => group.rows.length > 0)) {
      const workspaceRoot = await realpath(input.workspacePath);
      const directory = jobDirectory(workspaceRoot, input.jobId);
      // A retried job starts from an empty directory, so a copy never collides with an older one.
      await removeJobAttachments(workspaceRoot, input.jobId);
      let total = 0;
      let prepared = false;
      let index = -1;
      const used = new Set<string>();
      try {
        for (const group of groups) for (const row of group.rows) {
          index += 1;
          const lines = group.lines;
          const knownSize = row.size_bytes === null || row.size_bytes === undefined ? null : Number(row.size_bytes);
          const skip = (reason: string) => { const label = fileLabel(row, row.name, knownSize); lines.push(`${label}${label === kindLabel(row.kind) ? ' ' : ''}未附上：${reason}（attachmentId: ${row.attachment_id}）`); };
          if (row.status !== 'ready') {
            // A row that the automatic path still owns: the download-complete continuation delivers the file, so the line says so.
            if (ownedByAutomaticPath(row, limit)) lines.push(`${fileLabel(row, row.name, knownSize)} ${OWNED_NOTE}（attachmentId: ${row.attachment_id}）`);
            else skip(notReadyReason(row));
            continue;
          }
          const size = Number(row.size_bytes);
          if (!Number.isFinite(size) || size < 0) { skip(VERIFY_FAILED); continue; }
          if (files.length >= AGENT_ATTACHMENT_LIMITS.maxFiles || size > AGENT_ATTACHMENT_LIMITS.maxFileBytes
            || total + size > AGENT_ATTACHMENT_LIMITS.maxTotalBytes) { skip('檔案過大'); continue; }
          const path = await attachments.resolveReadyPath(row.attachment_id).catch(() => null);
          if (!path) { skip(VERIFY_FAILED); continue; }
          if (!prepared) {
            await mkdir(directory, { recursive: true });
            assertWithin(workspaceRoot, await realpath(directory));
            prepared = true;
          }
          const outcome = await copyReadyFile({ row, source: path, directory, jobId: input.jobId, index, used });
          if ('reason' in outcome) { skip(outcome.reason); continue; }
          files.push(outcome.file);
          total += outcome.file.size;
          lines.push(`${fileLabel(row, outcome.file.name, outcome.file.size)}已附上`);
        }
      } finally {
        // With no accepted file, nothing stays on disk. Accepted files stay until the job ends.
        if (files.length === 0) await removeJobAttachments(workspaceRoot, input.jobId);
      }
    }
    const quotedSection = quotedId ? `${HEADER}${quotedGroup.lines.join('\n')}` : '';
    // Rows that the automatic download path still owns after the wait (same rule as the wait): their lines name the state, and the job waits for them.
    const pendingAttachmentIds = [...new Set(groups.flatMap((group) => group.rows.filter((row) => ownedByAutomaticPath(row, limit)).map((row) => row.attachment_id)))];
    const pendingField = pendingAttachmentIds.length > 0 ? { pendingAttachmentIds } : {};
    const waitedSection = waitedGroup.lines.length > 0 ? `${WAITED_HEADER}${waitedGroup.lines.join('\n')}` : '';
    if (turn) {
      // A Turn job: the text of its messages is in the job prompt. This section adds the files, the details and the failures to attach.
      const currentLines = turnGroups.flatMap((group) => group.lines.map((line) => `${group.label} ${line}`));
      const currentSection = currentLines.length > 0 ? `${TURN_FILES_HEADER}${currentLines.join('\n')}` : '';
      const earlierLines = earlierTurns.map((earlier) => [...earlier.groups.flatMap((group) => group.lines), ...(earlier.reply ? [earlier.reply] : [])].join('\n'))
        .filter((text) => text.length > 0);
      const earlierSection = earlierLines.length > 0 ? `${EARLIER_HEADER}${earlierLines.join(EARLIER_SEPARATOR)}` : '';
      const textSection = currentText ? `${TURN_TEXT_HEADER}${currentText}` : '';
      const carriedSection = carried.length > 0
        ? `${CARRIED_HEADER}${carried.map((item) => `- ${item.text}${item.reason ? `（${item.reason}）` : ''}`).join('\n')}` : '';
      const section = `${quotedId ? `${HEADER}${quotedGroup.lines.join('\n')}` : ''}${textSection}${currentSection}${earlierSection}${carriedSection}${waitedSection}`;
      return section || files.length > 0 ? { section, files, ...pendingField } : null;
    }
    const turnSection = turnGroups.length > 0 ? `${TURN_HEADER}${turnGroups.flatMap((group) => group.lines).join('\n')}` : '';
    return { section: `${quotedSection}${turnSection}${waitedSection}`, files, ...pendingField };
  };
}

/** The result of steerAttachmentPreparer: `ready` with the copied file paths of each message, or not ready (the batch becomes QUEUE). */
export type SteerAttachmentResult = { ready: true; paths: Map<string, string[]> } | { ready: false };

/**
 * The attachments of messages that go into a running turn (INSERT, design 14). Each attachment is copied into `.agent-attachments/<jobId>/`
 * with the same copy and checks as the Turn prompt (copyReadyFile, the same limits), and the copy never replaces a file that is there. An attachment that is
 * not ready (not downloaded, external source, a failed check, over a limit) makes the whole batch not ready. Nothing is downloaded here.
 */
export function createSteerAttachmentPreparer(dependencies: { database: ReplyContextDatabase; attachments: Pick<ReplyContextDependencies['attachments'], 'resolveReadyPath'> }):
  (input: { jobId: string; accountId: string; chatId: string; workspacePath: string; messages: ReadonlyArray<{ messageId: string; kind: string }> }) => Promise<SteerAttachmentResult> {
  const withFile = new Set(['image', 'video', 'audio', 'file']);
  return async (input) => {
    const paths = new Map<string, string[]>();
    const wanted = input.messages.filter((message) => withFile.has(message.kind));
    if (wanted.length === 0) return { ready: true, paths };
    const rowsOf = async (messageId: string): Promise<AttachmentRow[]> =>
      (await dependencies.database.query(ATTACHMENTS_SQL, [input.accountId, 'direct', input.chatId, messageId])).rows as AttachmentRow[];
    const groups: Array<{ messageId: string; rows: AttachmentRow[] }> = [];
    for (const message of wanted) {
      const rows = await rowsOf(message.messageId);
      if (rows.length === 0 || rows.some((row) => row.status !== 'ready')) return { ready: false };
      groups.push({ messageId: message.messageId, rows });
    }
    const workspaceRoot = await realpath(input.workspacePath);
    const directory = jobDirectory(workspaceRoot, input.jobId);
    await mkdir(directory, { recursive: true });
    assertWithin(workspaceRoot, await realpath(directory));
    // The files that the job has already: the names stay unique and the limits count them.
    const used = new Set<string>();
    let count = 0;
    let total = 0;
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      used.add(entry.name.toLowerCase());
      count += 1;
      total += (await stat(join(directory, entry.name))).size;
    }
    let index = count;
    for (const group of groups) {
      const copied: string[] = [];
      for (const row of group.rows) {
        const size = Number(row.size_bytes);
        if (!Number.isFinite(size) || size < 0 || count >= AGENT_ATTACHMENT_LIMITS.maxFiles || size > AGENT_ATTACHMENT_LIMITS.maxFileBytes
          || total + size > AGENT_ATTACHMENT_LIMITS.maxTotalBytes) return { ready: false };
        const source = await dependencies.attachments.resolveReadyPath(row.attachment_id).catch(() => null);
        if (!source) return { ready: false };
        const outcome = await copyReadyFile({ row, source, directory, jobId: input.jobId, index, used, exclusive: true });
        if ('reason' in outcome) return { ready: false };
        index += 1;
        count += 1;
        total += outcome.file.size;
        copied.push(outcome.file.absolutePath);
      }
      paths.set(group.messageId, copied);
    }
    return { ready: true, paths };
  };
}
