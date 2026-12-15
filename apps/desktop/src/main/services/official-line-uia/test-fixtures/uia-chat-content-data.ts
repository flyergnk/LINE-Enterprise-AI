// 同名聊天室內容確認測試的假資料：假清單項目 Name、假 DB 訊息、假訊息 Name 與預期結果。不含任何真實使用者資料。
import type { ChatContentExpectation, PreviewExpectation, StoredMessage } from '../index.js';
import { FAKE_DATE_LABEL, localIso } from './uia.js';

export const CONTENT_TITLE = 'Fake Person A';
/** 以 CONTENT_TITLE 開頭的清單項目 Name。 */
export const contentItem = (...fields: string[]): string => [CONTENT_TITLE, ...fields].join(', ');

/** 假的 DB 訊息（預設：對方傳來的純文字）。 */
export function storedMessage(overrides: Partial<StoredMessage> = {}): StoredMessage {
  return { direction: 'inbound', senderName: CONTENT_TITLE, kind: 'text', text: 'fake hello', recalled: false, occurredAt: localIso(7, 26), ...overrides };
}

/** 假的內容預期值：目標的最新文字（null = 不是純文字），以及其他同名聊天室的預覽。 */
export function contentExpectation(targetText: string | null, others: PreviewExpectation[] = [], targetIsGroup: boolean | null = false,
  otherIsGroup: boolean | null = false): ChatContentExpectation {
  return {
    target: targetText === null ? { kind: 'unknown' } : { kind: 'text', text: targetText, occurredAt: localIso(7, 26) },
    targetIsGroup,
    others: others.map((preview) => ({ isGroup: otherIsGroup, preview, recent: [], recentComplete: true })),
    recent: [],
  };
}

// ── formatDateLabel / formatTimeLabel ──
export const DATE_LABEL_CASE = { iso: localIso(7, 26), label: FAKE_DATE_LABEL };
export const TIME_LABEL_CASES: { iso: string; label: string }[] = [
  { iso: localIso(7, 26), label: '上午 7:26' },
  { iso: localIso(13, 5), label: '下午 1:05' },
  { iso: localIso(0, 5), label: '上午 12:05' },
];

// ── parsePreview ──
export const NO_PREVIEW_NAMES = [CONTENT_TITLE, contentItem('3人')];
export const NO_PREVIEW_EXPECTED = { kind: 'none' };
export const PREVIEW_CASES: { name: string; expected: unknown }[] = [
  { name: contentItem('fake hello', FAKE_DATE_LABEL),
    expected: { kind: 'preview', dateLabel: FAKE_DATE_LABEL, previews: new Set(['fake hello']) } },
  { name: contentItem('2', '3人', 'fake, hi', FAKE_DATE_LABEL),
    expected: { kind: 'preview', dateLabel: FAKE_DATE_LABEL, previews: new Set(['2, 3人, fake, hi', '3人, fake, hi', 'fake, hi']) } },
];
export const UNPARSABLE_PREVIEW_NAMES = [
  'Fake Person B, fake hello, 2026年12月8日',
  contentItem('fake hello', '上午 7:26'),
  contentItem('fake hello'),
];

// ── collectPlainTexts ──
export interface CollectCase {
  rows: StoredMessage[];
  pageSize: number;
  count: number;
  maxPages: number;
  expected: Record<string, unknown>;
}
export const COLLECT_ENOUGH_CASE: CollectCase = {
  rows: [storedMessage({ text: 'fake 1' }), ...Array.from({ length: 29 }, () => storedMessage({ recalled: true })), storedMessage({ text: 'fake shared' })],
  pageSize: 10, count: 2, maxPages: 20,
  expected: { recentComplete: true, recent: [
    { own: false, senderName: CONTENT_TITLE, text: 'fake 1', occurredAt: localIso(7, 26) },
    { own: false, senderName: CONTENT_TITLE, text: 'fake shared', occurredAt: localIso(7, 26) },
  ] },
};
/** 列已取完：只比對 recentComplete。 */
export const COLLECT_RUN_OUT_CASE: CollectCase = {
  rows: [storedMessage({ text: 'fake 1' })], pageSize: 10, count: 5, maxPages: 20, expected: { recentComplete: true },
};
export const COLLECT_PAGE_LIMIT_CASE: CollectCase = {
  rows: Array.from({ length: 50 }, () => storedMessage({ recalled: true })), pageSize: 10, count: 5, maxPages: 3,
  expected: { recent: [], recentComplete: false },
};

// ── previewExpectation / recentTextMessages ──
export const PREVIEW_EXPECTATION_CASES: { rows: StoredMessage[]; expected: unknown }[] = [
  { rows: [], expected: { kind: 'none' } },
  { rows: [storedMessage(), storedMessage({ text: 'older' })], expected: { kind: 'text', text: 'fake hello', occurredAt: localIso(7, 26) } },
  ...[storedMessage({ kind: 'sticker', text: null }), storedMessage({ recalled: true }), storedMessage({ text: '' }), storedMessage({ kind: 'image' })]
    .map((latest) => ({ rows: [latest, storedMessage()], expected: { kind: 'unknown' } })),
];
export const RECENT_TEXT_CASE = {
  rows: [storedMessage({ text: 'c' }), storedMessage({ kind: 'sticker', text: null }), storedMessage({ text: 'b', direction: 'outbound' }),
    storedMessage({ text: 'a' })],
  limit: 2,
  expected: [
    { own: false, senderName: CONTENT_TITLE, text: 'c', occurredAt: localIso(7, 26) },
    { own: true, senderName: CONTENT_TITLE, text: 'b', occurredAt: localIso(7, 26) },
  ],
};

// ── decideByContent ──
export interface DecideCase {
  candidates: { index: number; itemName: string; isGroup: boolean }[];
  expectation: ChatContentExpectation;
  expected: unknown;
}
const TWINS = [
  { index: 1, itemName: contentItem('fake hello', FAKE_DATE_LABEL), isGroup: false },
  { index: 2, itemName: contentItem('fake bye', FAKE_DATE_LABEL), isGroup: false },
];
const MISMATCH = { action: 'reject', code: 'chat_window_content_mismatch' };
export const DECIDE_OPEN_CASES: DecideCase[] = [
  { candidates: TWINS, expectation: contentExpectation('fake hello', [{ kind: 'text', text: 'fake bye', occurredAt: localIso(7, 0) }]),
    expected: { action: 'open', index: 1 } },
  { candidates: [...TWINS, { index: 3, itemName: CONTENT_TITLE, isGroup: false }],
    expectation: contentExpectation('fake bye', [{ kind: 'none' }, { kind: 'unknown' }]), expected: { action: 'open', index: 2 } },
];
export const DECIDE_UNVERIFIABLE_CASE: DecideCase = {
  candidates: TWINS, expectation: contentExpectation(null), expected: { action: 'reject', code: 'chat_window_content_unverifiable' },
};
export const DECIDE_MISMATCH_CASES: DecideCase[] = [
  { candidates: TWINS, expectation: contentExpectation('fake other'), expected: MISMATCH },
  { candidates: [1, 2].map((index) => ({ index, itemName: contentItem('fake hello', FAKE_DATE_LABEL), isGroup: false })),
    expectation: contentExpectation('fake hello'), expected: MISMATCH },
  { candidates: [{ index: 1, itemName: contentItem('fake hello', '2026年12月7日'), isGroup: false }],
    expectation: contentExpectation('fake hello'), expected: MISMATCH },
];
/** 候選的 Name 可以剝成「2, fake hello」或「fake hello」：另一個同名聊天室的最新訊息正好是「2, fake hello」。 */
export const DECIDE_AMBIGUOUS_CASE: DecideCase = {
  candidates: [{ index: 1, itemName: contentItem('2', 'fake hello', FAKE_DATE_LABEL), isGroup: false }],
  expectation: contentExpectation('fake hello', [{ kind: 'text', text: '2, fake hello', occurredAt: localIso(7, 26) }]),
  expected: MISMATCH,
};
const MIXED = [
  { index: 1, itemName: contentItem('fake hi', FAKE_DATE_LABEL), isGroup: false },
  { index: 4, itemName: contentItem('3人', 'fake hi', FAKE_DATE_LABEL), isGroup: true },
];
const HI: PreviewExpectation = { kind: 'text', text: 'fake hi', occurredAt: localIso(7, 26) };
/** 直接聊天與同名群組的預覽相同：靠群組旗標區分；類型不確定（null）時不排除，兩個候選都符合，拒絕。 */
export const DECIDE_GROUP_FLAG_CASES: DecideCase[] = [
  { candidates: MIXED, expectation: contentExpectation('fake hi', [HI], false, true), expected: { action: 'open', index: 1 } },
  { candidates: MIXED, expectation: contentExpectation('fake hi', [HI], true, false), expected: { action: 'open', index: 4 } },
  { candidates: MIXED, expectation: contentExpectation('fake hi', [HI], null, true), expected: MISMATCH },
];

// ── expectedMessageNames / verifyMessages ──
const OTHER_MESSAGE = { own: false, senderName: CONTENT_TITLE, text: 'fake hello', occurredAt: localIso(7, 26) };
const OWN_MESSAGE = { own: true, senderName: 'Fake Me', text: 'fake, reply', occurredAt: localIso(13, 5) };
export const EXPECTED_NAMES_CASES = [
  { message: OTHER_MESSAGE, expected: ['Fake Person A, fake hello, 上午 7:26'] },
  { message: OWN_MESSAGE, expected: ['fake, reply, 下午 1:05, 已讀', 'fake, reply, 下午 1:05'] },
  { message: { ...OTHER_MESSAGE, senderName: null }, expected: [] },
];

type VerifyExpectation = Pick<ChatContentExpectation, 'recent' | 'others'>;
export interface VerifyCase {
  names: string[];
  expectation: VerifyExpectation;
  expected: boolean;
}
const only = (recent: (typeof OWN_MESSAGE)[]): VerifyExpectation => ({ recent, others: [] });
export const VERIFY_MATCH_CASES: VerifyCase[] = [
  { names: ['2026年12月8日', 'Fake Person A, fake hello, 上午 7:26'], expectation: only([OWN_MESSAGE, OTHER_MESSAGE]), expected: true },
  { names: ['fake, reply, 下午 1:05'], expectation: only([OWN_MESSAGE]), expected: true },
  // 群組：自己的訊息結尾是「已讀 N」。
  { names: ['fake, reply, 下午 1:05, 已讀 2'], expectation: only([OWN_MESSAGE]), expected: true },
  { names: ['fake, reply, 下午 1:05, 已讀 x'], expectation: only([OWN_MESSAGE]), expected: false },
  { names: ['Fake Person A, fake hello, 上午 7:27', 'fake, reply, 下午 1:05, 已編輯'], expectation: only([OWN_MESSAGE, OTHER_MESSAGE]), expected: false },
  { names: [], expectation: only([OWN_MESSAGE]), expected: false },
];
const SAME_NAME_CHAT = { isGroup: true, preview: { kind: 'none' as const }, recent: [OTHER_MESSAGE], recentComplete: true };

/** 0.1.44：用訊息搜尋開同名聊天室的搜尋字串（目標獨有、至少 4 字、前 20 長度、換行改空白）。 */
const textMessage = (text: string) => ({ own: true, senderName: null, text, occurredAt: localIso(8, 0) });
export const MESSAGE_QUERY_CASES: Array<{ name: string; expectation: Pick<ChatContentExpectation, 'recent' | 'others'>; expected: string | null }> = [
  { name: 'skips a short message and joins lines with spaces',
    expectation: { recent: [textMessage('ok'), textMessage('fake one\n\ttwo  x ')], others: [] }, expected: 'fake one two x' },
  { name: 'skips a message the other same-name chat also has',
    expectation: { recent: [textMessage('fake hello'), textMessage('fake only mine')], others: [SAME_NAME_CHAT] }, expected: 'fake only mine' },
  { name: 'skips a message inside the other chat preview',
    expectation: { recent: [textMessage('fake shared'), textMessage('fake mine')],
      others: [{ ...SAME_NAME_CHAT, recent: [], preview: { kind: 'text', text: 'note: fake shared!', occurredAt: localIso(7, 0) } }] },
    expected: 'fake mine' },
  { name: 'keeps the first 20 characters (search box limit)', expectation: { recent: [textMessage('假'.repeat(50))], others: [] },
    expected: '假'.repeat(20) },
  { name: 'does not split a surrogate pair at the limit', expectation: { recent: [textMessage(`${'a'.repeat(19)}😀b`)], others: [] },
    expected: 'a'.repeat(19) },
  { name: 'trims a space left at the cut', expectation: { recent: [textMessage(`${'a'.repeat(19)} bcd`)], others: [] }, expected: 'a'.repeat(19) },
  { name: 'returns null without a usable message', expectation: { recent: [textMessage('hi'), textMessage('fake hello')], others: [SAME_NAME_CHAT] },
    expected: null },
];
const SHOWN = ['Fake Person A, fake hello, 上午 7:26', 'fake, reply, 下午 1:05'];
export const VERIFY_SAME_NAME_CASES: VerifyCase[] = [
  { names: [SHOWN[0] ?? ''], expectation: { recent: [OTHER_MESSAGE], others: [SAME_NAME_CHAT] }, expected: false },
  { names: SHOWN, expectation: { recent: [OTHER_MESSAGE, OWN_MESSAGE], others: [SAME_NAME_CHAT] }, expected: true },
  // 其他同名聊天室的訊息沒有取完整：無法排除，不通過。
  { names: SHOWN, expectation: { recent: [OTHER_MESSAGE, OWN_MESSAGE], others: [{ ...SAME_NAME_CHAT, recentComplete: false }] }, expected: false },
];
