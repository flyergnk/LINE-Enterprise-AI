// Lookup of the target message of a delete (port of `createDeleteLookup` of LineBridge src/main/index.ts, F3 〈刪除訊息〉).
// The chat must be one of the chats with the same name (the expected content for the find component). The target message is searched from the
// newest message backwards in pages; it must be a text message that is not recalled and whose expected Names can be built (listedMessageNames:
// a normal text message, or a reply of another member to a text message). After the page that holds the target, one more page is read
// (older neighbour messages and reply targets). The neighbours are built by deleteNeighborNames.
// The message text is used only inside the system: the comparison and the approval card. It never goes into a log row, an audit detail or a result.
// Differences from the LineBridge original: the reads are asynchronous (PostgreSQL); the reply target of each message is read in one query for
// all loaded messages (`listReplyTargets`) instead of one query for each message (same result, fewer round trips).
import { deleteNeighborNames, listedMessageNames, type ChatContentExpectation, type ChatContentFormat, type ListedMessage } from '../../official-line-uia/index.js';
import { buildChatContentExpectation, type FindExpectationConfig, type FindExpectationStore, type FindStoredMessage } from '../find/find-expectation.js';

/**
 * Error codes that this component makes itself.
 * - `official_line_target_not_found`: the chat is not one of the chats with this name (the same code as the find and send flows).
 * - `official_line_delete_message_not_found`: the chat has no message with this id in the pages that were read.
 * - `official_line_delete_message_not_text`: the message is not a text message that is not recalled, or its expected Names cannot be built
 *   (for example a reply to a message that is not text).
 */
export const DELETE_LOOKUP_ERROR_CODES = ['official_line_target_not_found', 'official_line_delete_message_not_found', 'official_line_delete_message_not_text'] as const;
export type DeleteLookupErrorCode = typeof DELETE_LOOKUP_ERROR_CODES[number];

/** What the lookup reads from the database (OfficialLineControlRepository satisfies it). */
export interface DeleteLookupStore extends FindExpectationStore {
  listReplyTargets(accountId: string, chatType: string, chatId: string, messageIds: readonly string[]): Promise<Map<string, string>>;
}

export interface DeleteLookupConfig {
  /** Rows of one page and the most pages of the search for the target message (LineBridge: 100 and 10). */
  pageSize: number;
  maxPages: number;
  expectation: FindExpectationConfig;
  /** The display format of the official LINE client (for the expected Names). */
  format: ChatContentFormat;
}

/** The target message as the system knows it. */
export interface DeleteTargetInfo {
  expectation: ChatContentExpectation;
  /** Expected Names of the target message (1 to 4). */
  names: readonly string[];
  /** Expected Names of the next older (`prev`) and newer (`next`) message; null means that side is not compared. */
  neighbors: { prev: readonly string[] | null; next: readonly string[] | null };
  /** True for a message of the Primary Admin account. */
  own: boolean;
  senderName: string | null;
  text: string;
}

export type DeleteLookupResult = { ok: true; info: DeleteTargetInfo } | { ok: false; code: DeleteLookupErrorCode };

export async function lookupDeleteTarget(store: DeleteLookupStore, accountId: string, input: { title: string; chatId: string; messageId: string },
  config: DeleteLookupConfig): Promise<DeleteLookupResult> {
  const target = { chatType: 'community', chatId: input.chatId };
  const expectation = await buildChatContentExpectation(store, accountId, input.title, target, config.expectation);
  if (!expectation) return { ok: false, code: 'official_line_target_not_found' };
  const records: FindStoredMessage[] = [];
  let after: { occurredAt: string; messageId: string } | undefined;
  let foundAt = -1;
  for (let page = 0; page < config.maxPages; page += 1) {
    const rows = await store.listChatMessages(accountId, { chatType: 'community', chatId: input.chatId, limit: config.pageSize, ...(after ? { after } : {}) });
    records.push(...rows);
    const wasFound = foundAt >= 0;
    if (!wasFound) foundAt = records.findIndex((record) => record.key.messageId === input.messageId);
    // One more page after the page that holds the target (older neighbour messages and reply targets).
    if (wasFound || rows.length < config.pageSize) break;
    after = rows[rows.length - 1]?.key;
  }
  const found = records[foundAt];
  if (!found) return { ok: false, code: 'official_line_delete_message_not_found' };
  const replies = await store.listReplyTargets(accountId, 'community', input.chatId,
    records.filter((record) => record.kind === 'text').map((record) => record.key.messageId));
  const byId = new Map(records.map((record) => [record.key.messageId, record]));
  const listed = (record: FindStoredMessage): ListedMessage => {
    const replyId = record.kind === 'text' ? replies.get(record.key.messageId) ?? null : null;
    const quoted = replyId === null ? undefined : byId.get(replyId);
    return { own: record.direction === 'outbound', senderName: record.senderName, kind: record.kind, text: record.text, recalled: record.recalled,
      occurredAt: record.occurredAt, reply: replyId === null ? null : { senderName: quoted?.senderName ?? null, text: quoted?.text ?? null, kind: quoted?.kind ?? 'unknown' } };
  };
  const names = listedMessageNames(listed(found), config.format);
  if (names.length === 0) return { ok: false, code: 'official_line_delete_message_not_text' };
  const neighbors = deleteNeighborNames(records.map(listed), foundAt, config.format);
  return { ok: true, info: { expectation, names, neighbors, own: found.direction === 'outbound', senderName: found.senderName, text: found.text ?? '' } };
}
