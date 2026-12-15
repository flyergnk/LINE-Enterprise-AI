// Expected content of a chat for the official LINE find flow (port of the `expectations` function of LineBridge src/main/index.ts).
// It reads the stored same-name chats of the Primary Admin account and builds the ChatContentExpectation that the find component of
// official-line-uia uses to pick the right chat among chats with the same name (official-line-uia.md, Same-name chats).
// The message text only goes to the find component for comparison. It is never returned and never logged.
// Differences from LineBridge: the reads are asynchronous (PostgreSQL), so the page loop of `collectPlainTexts` is repeated here with
// `await`; the same-name chats come from the account of the Primary Admin.
import { previewExpectation, recentTextMessages, type ChatContentExpectation, type ExpectedMessage, type StoredMessage } from '../../official-line-uia/index.js';

/** One stored message plus its keyset position (the repository row). */
export type FindStoredMessage = StoredMessage & { key: { occurredAt: string; messageId: string } };

/** What the expectation builder reads (OfficialLineControlRepository satisfies it). */
export interface FindExpectationStore {
  listChatsByName(accountId: string, title: string): Promise<Array<{ chatType: string; chatId: string }>>;
  listChatMessages(accountId: string, input: { chatType: string; chatId: string; kinds?: readonly string[]; excludeKinds?: readonly string[];
    limit: number; after?: { occurredAt: string; messageId: string } }): Promise<FindStoredMessage[]>;
}

export interface FindExpectationConfig {
  /** How many latest non-event messages of each chat give the preview expectation. */
  scanLimit: number;
  /** How many latest plain text messages of the target the check after the open uses. */
  recentTextMessages: number;
  /** Plain text messages of the other same-name chats: rows per page and the most pages. */
  plainTextPageSize: number;
  plainTextMaxPages: number;
  /** How many latest plain text messages of each other same-name chat the check after the open needs (the count of list items that it reads). */
  verifyItemCount: number;
  /** Chat type -> group flag of the LINE chat list. A type that is not listed is not used to exclude a candidate. */
  listGroupFlag: Readonly<Record<string, boolean>>;
}

/** Plain text messages, newest first, `count` at most; pages back until enough rows are read or the chat has no more rows. */
async function plainTextsOf(store: FindExpectationStore, accountId: string, chat: { chatType: string; chatId: string }, count: number,
  config: Pick<FindExpectationConfig, 'plainTextPageSize' | 'plainTextMaxPages'>): Promise<{ recent: ExpectedMessage[]; recentComplete: boolean }> {
  const recent: ExpectedMessage[] = [];
  let after: { occurredAt: string; messageId: string } | undefined;
  for (let page = 0; page < config.plainTextMaxPages; page += 1) {
    const rows = await store.listChatMessages(accountId, { chatType: chat.chatType, chatId: chat.chatId, kinds: ['text'],
      limit: config.plainTextPageSize, ...(after ? { after } : {}) });
    recent.push(...recentTextMessages(rows, count - recent.length));
    if (recent.length >= count || rows.length < config.plainTextPageSize) return { recent, recentComplete: true };
    after = rows[rows.length - 1]?.key;
  }
  return { recent, recentComplete: false };
}

/**
 * The expected content of the target chat and of every other chat with the same name.
 * Returns null when the target is not one of the chats with exactly this name (the caller refuses the call and does not touch LINE).
 */
export async function buildChatContentExpectation(store: FindExpectationStore, accountId: string, title: string,
  target: { chatType: string; chatId: string }, config: FindExpectationConfig): Promise<ChatContentExpectation | null> {
  const same = await store.listChatsByName(accountId, title);
  const isTarget = (chat: { chatType: string; chatId: string }): boolean => chat.chatType === target.chatType && chat.chatId === target.chatId;
  const found = same.find(isTarget);
  if (!found) return null;
  const messagesOf = (chat: { chatType: string; chatId: string }): Promise<FindStoredMessage[]> =>
    store.listChatMessages(accountId, { chatType: chat.chatType, chatId: chat.chatId, excludeKinds: ['event'], limit: config.scanLimit });
  const groupFlag = (chatType: string): boolean | null => config.listGroupFlag[chatType] ?? null;
  const targetMessages = await messagesOf(found);
  const others: ChatContentExpectation['others'][number][] = [];
  for (const chat of same.filter((item) => !isTarget(item))) {
    // The plain text messages of the other chats are read up to the count that the check after the open reads: any of them can be on the screen.
    others.push({ isGroup: groupFlag(chat.chatType), preview: previewExpectation(await messagesOf(chat)),
      ...await plainTextsOf(store, accountId, chat, config.verifyItemCount, config) });
  }
  return {
    chatType: found.chatType,
    target: previewExpectation(targetMessages),
    targetIsGroup: groupFlag(found.chatType),
    others,
    recent: recentTextMessages(targetMessages, config.recentTextMessages),
  };
}
