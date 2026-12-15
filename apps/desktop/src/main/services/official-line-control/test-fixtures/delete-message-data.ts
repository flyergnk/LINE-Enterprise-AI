// Fake data of the delete flow tests. Ports of the cases of LineBridge tests/fixtures/delete-message-data.ts (PARSE_DELETE_CASES,
// CHAT_TAB_INACTIVE_CASES, DELETE_LOG_TEXT_CASE, PENDING_DELETE_ITEMS_CASE). Fake chats, senders and messages; no real data.
// The other cases of that file (action codes, search query, expected Names, neighbours, permission) are in the tests of official-line-uia and policy.

export const DELETE_ACCOUNT = 'acc-primary';
export const DELETE_TITLE = 'Fake Community';
export const DELETE_COMMUNITY_ID = 'c-fake-1';

/** The input of the tool: input -> `valid`, `invalid_input` (the contract schema refuses it) or `chat_type_unsupported` (the dispatcher refuses it). */
export const PARSE_DELETE_CASES: Array<[Record<string, unknown>, 'valid' | 'invalid_input' | 'chat_type_unsupported']> = [
  [{ title: 'Fake Community', chatType: 'community', chatId: 'c-fake-1', messageId: 'm-fake-1' }, 'valid'],
  [{ title: 'Fake Group', chatType: 'group', chatId: 'g-fake-1', messageId: 'm-fake-1' }, 'chat_type_unsupported'],
  [{ title: 'Fake Person', chatType: 'direct', chatId: 'u-fake-1', messageId: 'm-fake-1' }, 'chat_type_unsupported'],
  [{ title: '  ', chatType: 'community', chatId: 'c-fake-1', messageId: 'm-fake-1' }, 'invalid_input'],
  [{ title: 'Fake Community', chatType: 'community', chatId: 'c-fake-1' }, 'invalid_input'],
  [{ title: 'Fake Community', chatType: 'community', chatId: 'c-fake-1', messageId: 'm-fake-1', extra: 1 }, 'invalid_input'],
];

/** isChatTabInactive: the failure of the chat window find -> whether the main window is not on the Chat tab. */
export const CHAT_TAB_INACTIVE_CASES: Array<[{ code: string; cause?: string }, boolean]> = [
  [{ code: 'chat_window_find_failed', cause: 'uia_chat_tab_not_active' }, true],
  [{ code: 'uia_chat_tab_not_active' }, true],
  [{ code: 'chat_window_find_failed', cause: 'uia_chat_not_found' }, false],
  [{ code: 'chat_window_content_mismatch' }, false],
];

/** The stored messages of the fake community (newest first). The text decides the Names that the lookup builds. */
export const DELETE_MESSAGES = {
  other: { id: 'm-fake-1', senderName: 'Fake Member B', text: 'fake invite code', direction: 'inbound' as const },
  own: { id: 'm-fake-2', senderName: 'Fake Own Name', text: 'fake own text', direction: 'outbound' as const },
};

/** The item of the approval card: the sender (null for an own message) and the text. */
export const PENDING_DELETE_ITEMS_CASES: Array<[keyof typeof DELETE_MESSAGES, unknown]> = [
  ['other', { type: 'delete', messageId: 'm-fake-1', senderName: 'Fake Member B', text: 'fake invite code' }],
  ['own', { type: 'delete', messageId: 'm-fake-2', senderName: null, text: 'fake own text' }],
];
