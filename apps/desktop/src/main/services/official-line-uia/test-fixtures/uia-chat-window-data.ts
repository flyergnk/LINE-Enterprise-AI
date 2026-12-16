// 找聊天室窗測試的假資料：LineUia 假回應行、假候選、假訊息 Name 與預期結果。不含任何真實使用者資料。
import type { ChatContentExpectation, ChatWindowCandidate, UiaResponse } from '../index.js';
import { FAKE_CONTENT_FORMAT, FAKE_DATE_LABEL, LINE_UIA_RESOURCE_ROOT, localIso, MEASURED_VERSION } from './uia.js';

/** 回應表的一格：固定回應，或依參數決定回應。 */
export type WindowTableEntry = UiaResponse | ((params: Record<string, unknown>) => UiaResponse);
export type WindowTable = Record<string, WindowTableEntry>;
/** 回應表沒有這個指令時的假回應。 */
export const MISSING_TABLE_RESPONSE: UiaResponse = { ok: false, code: 'uia_test_missing' };

export const WINDOW_NAME = 'Fake Person A';
export const FINDER_CONFIG = { openTimeoutMs: 3000, pollMs: 250, verifyItemCount: 30, format: FAKE_CONTENT_FORMAT };

/** 解析後的候選（預設：名稱確定的 1:1）。 */
export function windowCandidate(overrides: Partial<ChatWindowCandidate> = {}): ChatWindowCandidate {
  return { index: 0, chatName: WINDOW_NAME, exactName: true, isGroup: false, memberCount: null, unreadCount: null, dateLabel: null, ...overrides };
}

// ── parseUiaResponseLine ──
export const RESPONSE_LINE_CASES: { stdout: string; expected: unknown }[] = [
  { stdout: '\r\n{"ok":true,"version":"1"}\r\n{"ok":false}', expected: { ok: true, version: '1' } },
  { stdout: '{"ok":false,"code":"uia_chat_not_found"}\n', expected: { ok: false, code: 'uia_chat_not_found' } },
];
export const INVALID_RESPONSE_LINES = ['', '\n\n', 'not json', '[1]', '{"ok":false}', '{"ok":false,"code":"Bad-Code"}', '{"ok":"yes"}', 'null'];

// ── parseCandidates ──
export const RAW_CANDIDATES_INPUT = [
  { index: 2, exactName: true, chatName: WINDOW_NAME, isGroup: true, memberCount: 3, unreadCount: 1.5, dateLabel: 'Fake date' },
  { index: 4, exactName: true, chatName: WINDOW_NAME, isGroup: false, itemName: `${WINDOW_NAME}, fake hello, ${FAKE_DATE_LABEL}` },
];
export const PARSED_CANDIDATES_EXPECTED = [
  { ...windowCandidate({ index: 2, isGroup: true, memberCount: 3, dateLabel: 'Fake date' }), itemName: null },
  { ...windowCandidate({ index: 4 }), itemName: `${WINDOW_NAME}, fake hello, ${FAKE_DATE_LABEL}` },
];
export const MALFORMED_CANDIDATE_LISTS: unknown[] = [null, {}, [null], [{ index: -1, exactName: true, isGroup: false, chatName: null }],
  [{ index: 0, exactName: 'yes', isGroup: false, chatName: null }], [{ index: 0, exactName: true, isGroup: false, chatName: 5 }],
  [{ index: 0, exactName: true, isGroup: false, chatName: null, itemName: 5 }]];

// ── decideCandidates ──
export const DECIDE_OPEN_CANDIDATE_CASE: { candidates: ChatWindowCandidate[]; expected: unknown } = {
  candidates: [windowCandidate({ index: 4 })], expected: { action: 'open', index: 4 },
};
export const DECIDE_REJECT_CANDIDATE_CASES: { candidates: ChatWindowCandidate[]; expected: unknown }[] = [
  { candidates: [], expected: { action: 'reject', code: 'chat_window_not_found' } },
  { candidates: [windowCandidate(), windowCandidate({ index: 1, chatName: null })], expected: { action: 'reject', code: 'chat_window_ambiguous' } },
  { candidates: [windowCandidate({ chatName: null })], expected: { action: 'reject', code: 'chat_window_name_uncertain' } },
];

// ── createChatWindowFinder（只給名稱）──
const found = (candidates: unknown[]): UiaResponse => ({ ok: true, version: MEASURED_VERSION, candidates });
const RAW_CANDIDATE = { index: 3, exactName: true, chatName: WINDOW_NAME, isGroup: false, memberCount: null, unreadCount: null, dateLabel: null };

export const FINDER_OPEN_TABLE: WindowTable = {
  find_chat: found([RAW_CANDIDATE]),
  open_chat: { ok: true, version: MEASURED_VERSION, window: 'main', titleMatch: 'exact', chatKind: 'one_to_one' },
};
export const FINDER_OPEN_EXPECTED = {
  ok: true, title: WINDOW_NAME, window: 'main', alreadyOpen: false, titleMatch: 'exact', chatKind: 'one_to_one', contentVerified: false,
  lineVersion: MEASURED_VERSION,
};
/** 0.1.40：搜尋框找得到 → open_chat 也用搜尋（search: true）；搜尋失敗 → 切「全部」篩選的 find_chat／open_chat（沒有 search）。 */
export const FINDER_SEARCH_CASES: { name: string; table: WindowTable }[] = [
  { name: 'search finds it', table: {
    find_chat: (p) => (p.search === true ? found([RAW_CANDIDATE]) : { ok: false, code: 'uia_filter_switch_failed' }),
    open_chat: (p) => (p.search === true ? OPENED : { ok: false, code: 'uia_test_wrong_mode' }),
  } },
  { name: 'search fails, filter switch finds it', table: {
    find_chat: (p) => (p.search === true ? { ok: false, code: 'uia_search_busy' } : found([RAW_CANDIDATE])),
    open_chat: (p) => (p.search === undefined && p.currentFilter === undefined ? OPENED : { ok: false, code: 'uia_test_wrong_mode' }),
  } },
];
/**
 * searchFirst（delete_message）：目前篩選的清單也找得到，但只有搜尋框開得起來。
 * searchFirst 時用搜尋開啟；沒有 searchFirst 時走目前篩選，開啟失敗。
 */
export const FINDER_SEARCH_FIRST_TABLE: WindowTable = {
  find_chat: (p) => (p.search === true || p.currentFilter === true ? found([RAW_CANDIDATE]) : { ok: false, code: 'uia_filter_switch_failed' }),
  open_chat: (p) => (p.search === true ? OPENED : { ok: false, code: 'uia_test_wrong_mode' }),
};
export const FINDER_SEARCH_FIRST_CASES: { searchFirst: boolean; expected: unknown; routes: string[] }[] = [
  { searchFirst: true, expected: FINDER_OPEN_EXPECTED, routes: ['search'] },
  { searchFirst: false, expected: { ok: false, code: 'chat_window_open_failed', cause: 'uia_test_wrong_mode' }, routes: ['current'] },
];
/** FINDER_SEARCH_CASES 各案例走的路（onRoute）；搜尋試過但沒用上時附搜尋的結果代碼。 */
export const FINDER_SEARCH_ROUTES: Record<string, unknown[]> = {
  'search finds it': [['search', undefined]],
  'search fails, filter switch finds it': [['all', { searchCode: 'uia_search_busy' }]],
};
/** 已開著而且比對通過：走 open。 */
export const FINDER_OPEN_ROUTES = ['open'];
export const FINDER_PREEXISTING_TABLE: WindowTable = {
  find_chat: found([RAW_CANDIDATE]),
  open_chat: { ok: false, code: 'uia_open_title_preexisting', version: MEASURED_VERSION, window: 'separate' },
};
export const FINDER_PREEXISTING_EXPECTED = {
  ok: true, title: WINDOW_NAME, window: 'separate', alreadyOpen: true, titleMatch: null, chatKind: null, contentVerified: false,
  lineVersion: MEASURED_VERSION,
};
export const FINDER_AMBIGUOUS_TABLE: WindowTable = { find_chat: found([RAW_CANDIDATE, { ...RAW_CANDIDATE, index: 5, isGroup: true, memberCount: 3 }]) };
export const FINDER_AMBIGUOUS_EXPECTED = { ok: false, code: 'chat_window_ambiguous', lineVersion: MEASURED_VERSION };
export const FINDER_AMBIGUOUS_INDEXES = [3, 5];

export const FINDER_FAILURE_CASES: { table: WindowTable; expected: unknown }[] = [
  { table: { find_chat: { ok: false, code: 'uia_chat_not_found' } }, expected: { ok: false, code: 'chat_window_not_found', cause: 'uia_chat_not_found' } },
  { table: { find_chat: { ok: false, code: 'uia_client_timeout' } }, expected: { ok: false, code: 'chat_window_find_failed', cause: 'uia_client_timeout' } },
  { table: { find_chat: found([{ index: 'x' }]) }, expected: { ok: false, code: 'chat_window_bad_response', lineVersion: MEASURED_VERSION } },
  { table: { find_chat: found([RAW_CANDIDATE]), open_chat: { ok: false, code: 'uia_chat_kind_mismatch' } },
    expected: { ok: false, code: 'chat_window_open_failed', cause: 'uia_chat_kind_mismatch' } },
  { table: { find_chat: found([RAW_CANDIDATE]), open_chat: { ok: true, window: 'main' } }, expected: { ok: false, code: 'chat_window_bad_response' } },
];

// ── createChatWindowFinder（帶訊息內容，F3 同名聊天室）──
const contentItem = (index: number, preview: string) => ({
  index, exactName: true, chatName: WINDOW_NAME, isGroup: false, memberCount: null, unreadCount: null, dateLabel: FAKE_DATE_LABEL,
  itemName: `${WINDOW_NAME}, ${preview}, ${FAKE_DATE_LABEL}`,
});
const TWINS: UiaResponse = { ok: true, version: MEASURED_VERSION, candidates: [contentItem(1, 'fake hello'), contentItem(2, 'fake bye')] };
const OPENED: UiaResponse = { ok: true, version: MEASURED_VERSION, window: 'main', titleMatch: 'exact', chatKind: 'one_to_one' };
const PREEXISTING: UiaResponse = { ok: false, code: 'uia_open_title_preexisting', version: MEASURED_VERSION, window: 'main' };
const OTHER_RECENT = { own: false, senderName: WINDOW_NAME, text: 'fake bye', occurredAt: localIso(7, 0) };
const OTHER_CHAT = { isGroup: false, preview: { kind: 'text' as const, text: 'fake bye', occurredAt: localIso(7, 0) }, recent: [OTHER_RECENT],
  recentComplete: true };
export const WINDOW_EXPECTATION: ChatContentExpectation = {
  target: { kind: 'text', text: 'fake hello', occurredAt: localIso(7, 26) },
  targetIsGroup: false,
  others: [OTHER_CHAT],
  recent: [{ own: false, senderName: WINDOW_NAME, text: 'fake hello', occurredAt: localIso(7, 26) }],
};
/** 0.1.21：只有「有預期值、DB 沒有其他同名聊天室」才先用目前篩選找（不切篩選、不拉前景）。 */
export const CURRENT_FILTER_ELIGIBLE_CASES: Array<{ name: string; expectation: ChatContentExpectation | undefined; expected: boolean }> = [
  { name: 'no same-name chat in DB', expectation: { ...WINDOW_EXPECTATION, others: [] }, expected: true },
  { name: 'same-name chat in DB', expectation: WINDOW_EXPECTATION, expected: false },
  { name: 'no expectation', expectation: undefined, expected: false },
];
const messages = (names: string[]): UiaResponse => ({ ok: true, version: MEASURED_VERSION, window: 'main', itemCount: names.length, names });
/** 假的 LineUia open_chat：該列目前的 Name 和傳入的 itemName 不同時，照 LineUia 回 uia_candidate_changed。 */
const openRow = (current: Record<number, string>) => (params: Record<string, unknown>): UiaResponse =>
  params.itemName === current[params.index as number] ? OPENED : { ok: false, code: 'uia_candidate_changed', version: MEASURED_VERSION };
const SAME_NAME_OPEN = { ok: false, code: 'chat_window_same_name_open', cause: 'uia_open_title_preexisting', lineVersion: MEASURED_VERSION };
const SHARED_RECENT = { own: true, senderName: null, text: 'fake same', occurredAt: localIso(7, 10) };

export interface ContentFinderCase {
  table: WindowTable;
  expectation: ChatContentExpectation;
  expected: unknown;
}

/**
 * 開啟前聊天室沒開：open_chat 成功之前 read_messages 回 uia_chat_not_open（0.1.12 捷徑先讀已開聊天室，讀不到才走 find_chat）。
 * 每次呼叫都回新的狀態，同一個案例可以重複使用。
 */
const closedUntilOpened = (open: (params: Record<string, unknown>) => UiaResponse, names: string[]) => {
  let opened = false;
  return {
    open_chat: (params: Record<string, unknown>): UiaResponse => {
      const response = open(params);
      opened = response.ok === true;
      return response;
    },
    read_messages: (): UiaResponse => (opened ? messages(names) : { ok: false, code: 'uia_chat_not_open', version: MEASURED_VERSION }),
  };
};
/** 已經開著、內容相符、DB 沒有其他同名聊天室：contentVerified false（不算同名，同一批可以送多則）。 */
export const CONTENT_ALREADY_OPEN_FAST_SINGLE_CASE: ContentFinderCase = {
  table: { read_messages: messages([FAKE_DATE_LABEL, `${WINDOW_NAME}, fake hello, 上午 7:26`]) },
  expectation: { ...WINDOW_EXPECTATION, others: [] },
  expected: {
    ok: true, title: WINDOW_NAME, window: 'main', alreadyOpen: true, titleMatch: null, chatKind: null, contentVerified: false,
    lineVersion: MEASURED_VERSION,
  },
};
/** 已經開著、內容相符：只讀訊息清單，不呼叫 find_chat、open_chat（表裡沒有它們，呼叫就會失敗）。DB 有同名 → contentVerified true。 */
export const CONTENT_ALREADY_OPEN_FAST_CASE: ContentFinderCase = {
  table: { read_messages: messages([FAKE_DATE_LABEL, `${WINDOW_NAME}, fake hello, 上午 7:26`]) },
  expectation: WINDOW_EXPECTATION,
  expected: {
    ok: true, title: WINDOW_NAME, window: 'main', alreadyOpen: true, titleMatch: null, chatKind: null, contentVerified: true,
    lineVersion: MEASURED_VERSION,
  },
};

export const CONTENT_OPEN_CASE: ContentFinderCase = {
  get table(): WindowTable {
    return { find_chat: TWINS, ...closedUntilOpened(openRow({ 1: contentItem(1, 'fake hello').itemName }),
      [FAKE_DATE_LABEL, `${WINDOW_NAME}, fake hello, 上午 7:26`]) };
  },
  expectation: WINDOW_EXPECTATION,
  expected: {
    ok: true, title: WINDOW_NAME, window: 'main', alreadyOpen: false, titleMatch: 'exact', chatKind: 'one_to_one', contentVerified: true,
    lineVersion: MEASURED_VERSION,
  },
};
/**
 * T9.2：預期值帶目標的 chatType 時，find_chat／open_chat 收到同一個 chatType。假的 LineUia 只在收到 chatType 時回候選與開啟結果，
 * 沒收到時回 uia_argument_invalid（找聊天室窗回 chat_window_find_failed）。
 */
export const FAKE_CHAT_TYPE = 'direct';
const withChatType = (response: UiaResponse | ((params: Record<string, unknown>) => UiaResponse)) => (params: Record<string, unknown>): UiaResponse =>
  params.chatType !== FAKE_CHAT_TYPE ? { ok: false, code: 'uia_argument_invalid', argument: 'chatType' }
    : typeof response === 'function' ? response(params) : response;
export const CONTENT_CHAT_TYPE_CASE: ContentFinderCase = {
  get table(): WindowTable {
    return { find_chat: withChatType(TWINS), ...closedUntilOpened(withChatType(openRow({ 1: contentItem(1, 'fake hello').itemName })),
      [FAKE_DATE_LABEL, `${WINDOW_NAME}, fake hello, 上午 7:26`]) };
  },
  expectation: { ...WINDOW_EXPECTATION, chatType: FAKE_CHAT_TYPE },
  expected: CONTENT_OPEN_CASE.expected,
};
/** find_chat 之後兩列互換：檢查過的那一列現在是另一個聊天室。 */
export const CONTENT_SWAPPED_CASE: ContentFinderCase = {
  get table(): WindowTable {
    return { find_chat: TWINS, ...closedUntilOpened(openRow({ 1: contentItem(1, 'fake bye').itemName, 2: contentItem(2, 'fake hello').itemName }),
      [`${WINDOW_NAME}, fake hello, 上午 7:26`]) };
  },
  expectation: WINDOW_EXPECTATION,
  expected: { ok: false, code: 'chat_window_open_failed', cause: 'uia_candidate_changed', lineVersion: MEASURED_VERSION },
};
export const CONTENT_SHARED_MESSAGE_CASE: ContentFinderCase = {
  table: { find_chat: TWINS, open_chat: PREEXISTING, read_messages: messages(['fake same, 上午 7:10, 已讀']) },
  expectation: { ...WINDOW_EXPECTATION, recent: [SHARED_RECENT], others: [{ ...OTHER_CHAT, recent: [SHARED_RECENT] }] },
  expected: SAME_NAME_OPEN,
};
export const CONTENT_VERIFY_FAILED_CASES: ContentFinderCase[] = [
  { table: { find_chat: TWINS, open_chat: OPENED, read_messages: messages([`${WINDOW_NAME}, fake hello, 上午 7:27`]) },
    expectation: WINDOW_EXPECTATION, expected: { ok: false, code: 'chat_window_verify_failed', lineVersion: MEASURED_VERSION } },
  { table: { find_chat: TWINS, open_chat: OPENED, read_messages: { ok: false, code: 'uia_message_list_not_found' } },
    expectation: WINDOW_EXPECTATION, expected: { ok: false, code: 'chat_window_verify_failed', cause: 'uia_message_list_not_found' } },
];
export const CONTENT_PREEXISTING_CASES: ContentFinderCase[] = [
  { table: { find_chat: TWINS, open_chat: PREEXISTING, read_messages: messages([`${WINDOW_NAME}, fake bye, 上午 7:00`]) },
    expectation: WINDOW_EXPECTATION, expected: SAME_NAME_OPEN },
  { table: { find_chat: TWINS, open_chat: PREEXISTING, read_messages: messages([`${WINDOW_NAME}, fake hello, 上午 7:26`]) },
    expectation: WINDOW_EXPECTATION,
    expected: {
      ok: true, title: WINDOW_NAME, window: 'main', alreadyOpen: true, titleMatch: null, chatKind: null, contentVerified: true,
      lineVersion: MEASURED_VERSION,
    } },
];
/** 0.1.44：訊息搜尋沒有點開任何列（例如「訊息」區沒有這個名稱）→ 回預覽比對原本的錯誤。 */
const MESSAGE_NOT_FOUND: UiaResponse = { ok: false, code: 'uia_chat_not_found', version: MEASURED_VERSION };
export const CONTENT_SINGLE_MISMATCH_CASE: ContentFinderCase = {
  table: { find_chat: { ok: true, version: MEASURED_VERSION, candidates: [contentItem(1, 'fake bye')] }, open_chat_by_message: MESSAGE_NOT_FOUND },
  expectation: WINDOW_EXPECTATION,
  expected: { ok: false, code: 'chat_window_content_mismatch', lineVersion: MEASURED_VERSION },
};
export const CONTENT_UNVERIFIABLE_CASE: ContentFinderCase = {
  table: { find_chat: TWINS, open_chat_by_message: MESSAGE_NOT_FOUND },
  expectation: { ...WINDOW_EXPECTATION, target: { kind: 'unknown' } },
  expected: { ok: false, code: 'chat_window_content_unverifiable', lineVersion: MEASURED_VERSION },
};

/**
 * 0.1.44：預覽分不出同名聊天室（目標最新一則不是純文字）→ 用目標獨有的一句訊息搜尋開啟，開啟後一樣比對訊息清單。
 * 假的 LineUia 只在收到預期的 query 時開啟。
 */
const UNVERIFIABLE_EXPECTATION: ChatContentExpectation = { ...WINDOW_EXPECTATION, target: { kind: 'unknown' } };
const openByQuery = (query: string) => (params: Record<string, unknown>): UiaResponse =>
  params.query === query ? OPENED : { ok: false, code: 'uia_test_wrong_query' };
const closedUntilMessageOpened = (open: (params: Record<string, unknown>) => UiaResponse, names: string[]) => {
  const state = closedUntilOpened(open, names);
  return { open_chat_by_message: state.open_chat, read_messages: state.read_messages };
};
export const MESSAGE_OPEN_CASES: Array<ContentFinderCase & { name: string }> = [
  {
    name: 'opens by the target-only message and verifies it',
    get table(): WindowTable {
      return { find_chat: TWINS, ...closedUntilMessageOpened(openByQuery('fake hello'), [`${WINDOW_NAME}, fake hello, 上午 7:26`]) };
    },
    expectation: UNVERIFIABLE_EXPECTATION,
    expected: CONTENT_OPEN_CASE.expected,
  },
  {
    name: 'refuses when the opened chat fails the message check',
    get table(): WindowTable {
      return { find_chat: TWINS, ...closedUntilMessageOpened(openByQuery('fake hello'), [`${WINDOW_NAME}, fake bye, 上午 7:00`]) };
    },
    expectation: UNVERIFIABLE_EXPECTATION,
    expected: { ok: false, code: 'chat_window_verify_failed', lineVersion: MEASURED_VERSION },
  },
  {
    name: 'keeps the preview error when the search does not show exactly one row',
    table: { find_chat: TWINS, open_chat_by_message: { ok: false, code: 'uia_search_ambiguous', matched: 2 } },
    expectation: UNVERIFIABLE_EXPECTATION,
    expected: CONTENT_UNVERIFIABLE_CASE.expected,
  },
  {
    name: 'reports an open failure after the row was clicked',
    table: { find_chat: TWINS, open_chat_by_message: { ok: false, code: 'uia_open_title_mismatch', version: MEASURED_VERSION } },
    expectation: UNVERIFIABLE_EXPECTATION,
    expected: { ok: false, code: 'chat_window_open_failed', cause: 'uia_open_title_mismatch', lineVersion: MEASURED_VERSION },
  },
  {
    name: 'skips the search when the target has no message of its own',
    table: { find_chat: TWINS },
    expectation: { ...UNVERIFIABLE_EXPECTATION, recent: [{ own: true, senderName: null, text: 'fake bye', occurredAt: localIso(7, 1) }] },
    expected: CONTENT_UNVERIFIABLE_CASE.expected,
  },
];
/** 結果裡不能出現的清單項目預覽文字。 */
export const HIDDEN_PREVIEW_TEXT = 'fake hello';
export const CONTENT_NAME_UNCERTAIN_CASE: ContentFinderCase = {
  table: { find_chat: { ok: true, version: MEASURED_VERSION, candidates: [{ ...contentItem(1, 'fake hello'), chatName: null, exactName: false }] } },
  expectation: { ...WINDOW_EXPECTATION, others: [] },
  expected: { ok: false, code: 'chat_window_name_uncertain', lineVersion: MEASURED_VERSION },
};

// ── createUiaClient 搭配 LineUia.exe --pure ──
export const PURE_CLIENT_ARGS = ['--pure'];
export const PURE_CLIENT_TIMEOUT_MS = 20_000;
export const CHECK_VERSION_COMMAND = 'check_version';
export const PURE_CLIENT_CASES: { params: Record<string, unknown>; expected: unknown }[] = [
  { params: { version: MEASURED_VERSION }, expected: { ok: true, version: MEASURED_VERSION, profileVersion: MEASURED_VERSION, measured: true } },
  { params: {}, expected: { ok: false, code: 'uia_argument_invalid', argument: 'version' } },
];
export const MISSING_RESOURCE_ROOT = `${LINE_UIA_RESOURCE_ROOT}.missing`;
export const MISSING_RESOURCE_PARAMS = { version: MEASURED_VERSION };
export const MISSING_RESOURCE_EXPECTED = { ok: false, code: 'uia_client_resource_invalid' };
export const ABORTED_PARAMS = {};
export const ABORTED_EXPECTED = { ok: false, code: 'uia_client_aborted' };
/** 測試前提：建置好的 LineUia.exe 存在。 */
export const EXPECTED_LINE_UIA_EXE_EXISTS = true;
