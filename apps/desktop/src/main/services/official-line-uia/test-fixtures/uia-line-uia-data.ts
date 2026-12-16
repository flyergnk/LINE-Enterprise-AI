// LineUia.exe JSON 契約測試的假資料：假請求行與預期回應行（假聊天室名稱、假訊息 Name）。不含任何真實使用者資料。
import { FAKE_MEDIA_MESSAGES, IMAGE_DRAFT_VALUE } from './send-file.js';
import {
  CHAT_ITEM_CASES,
  CHAT_KIND_CASES,
  CHAT_TYPE_ITEM_CASES,
  EXPECTED_NOT_OWN_SUFFIX_RESPONSES,
  EXPECTED_OWN_SUFFIX_RESPONSES,
  MEASURED_VERSION,
  NON_STRING_CHAT_TYPE,
  NOT_OWN_MESSAGE_SUFFIXES,
  OWN_MESSAGE_SUFFIXES,
  TITLE_CASES,
  UIA_ERROR_CODES,
  UNKNOWN_CHAT_TYPE,
  UNKNOWN_VERSION,
} from './uia.js';

/** 請求與預期回應（順序對應）。 */
export interface ContractCase {
  requests: (object | string)[];
  expected: unknown[];
}

const NAME = 'Fake Person A';
const invalidArg = (argument: string) => ({ ok: false, code: 'uia_argument_invalid', argument });
const repeat = <T>(length: number, value: T): T[] => Array.from({ length }, () => value);

// ── 暫存檔 ──
export const SCRATCH_PREFIX = 'linebridge-uia-';
export const INVALID_WHITELIST_FILE = 'invalid-whitelist.json';
/** 版本設定缺欄位的白名單。 */
export const INVALID_WHITELIST_JSON = JSON.stringify({ schema: 1, processName: 'LINE', versions: { [MEASURED_VERSION]: { mainWindowClass: 'AllInOneWindow' } } });
export const MISSING_WHITELIST_FILE = 'missing.json';
export const invalidNamesWhitelistFile = (label: string): string => `invalid-names-${label.replace(/\W+/g, '-')}.json`;

// ── 版本白名單 ──
export const CHECK_MEASURED_VERSION = { command: 'check_version', version: MEASURED_VERSION };
export const CHECK_MEASURED_SUPPORTED = [{ ok: true, version: MEASURED_VERSION, profileVersion: MEASURED_VERSION, measured: true }];
/** 比已量測版本新的版本：用比它舊的已量測版本中最新的一版，measured 為 false。 */
export const UNKNOWN_VERSION_CASE: ContractCase = {
  requests: [{ command: 'check_version', version: UNKNOWN_VERSION }],
  expected: [{ ok: true, version: UNKNOWN_VERSION, profileVersion: MEASURED_VERSION, measured: false }],
};
/** 白名單只有比 LINE 新的版本：沒有更舊的，用最舊的一版。 */
export const OTHER_WHITELIST_EXPECTED = [{ ok: true, version: MEASURED_VERSION, profileVersion: '99.0.0.1', measured: false }];
export const UNKNOWN_VERSION_PARSE_CASE: ContractCase = {
  requests: [
    { command: 'parse_chat_item', version: UNKNOWN_VERSION, title: NAME, name: NAME },
    { command: 'match_title', version: UNKNOWN_VERSION, current: NAME, expected: NAME },
  ],
  expected: [true, true],
};
export const WHITELIST_UNREADABLE_EXPECTED = [{ ok: false, code: 'uia_whitelist_unreadable' }];
export const WHITELIST_INVALID_EXPECTED = [{ ok: false, code: 'uia_whitelist_invalid' }];

// ── LINE 程序版本 ──
export const DECIDE_LINE_SAME_CASE: ContractCase = {
  requests: [{ command: 'decide_line', versions: [MEASURED_VERSION, MEASURED_VERSION] }],
  expected: [{ ok: true, version: MEASURED_VERSION }],
};
export const DECIDE_LINE_UNREADABLE_CASE: ContractCase = {
  requests: [{ command: 'decide_line', versions: [MEASURED_VERSION, null] }, { command: 'decide_line', versions: [null] }],
  expected: repeat(2, { ok: false, code: 'uia_line_version_unreadable' }),
};
export const DECIDE_LINE_AMBIGUOUS_CASE: ContractCase = {
  requests: [{ command: 'decide_line', versions: [UNKNOWN_VERSION, MEASURED_VERSION] }],
  expected: [{ ok: false, code: 'uia_line_version_ambiguous', versions: [MEASURED_VERSION, UNKNOWN_VERSION].sort() }],
};
export const DECIDE_LINE_MALFORMED_CASE: ContractCase = {
  requests: [{ command: 'decide_line', versions: [] }, { command: 'decide_line' }, { command: 'decide_line', versions: [1] }],
  expected: [{ ok: false, code: 'uia_line_not_running' }, invalidArg('versions'), invalidArg('versions')],
};

// ── 聊天清單項目 Name、目前標題、標題列通話鈕 ──
export const CHAT_ITEM_CONTRACT_CASES: (ContractCase & { label: string })[] = CHAT_ITEM_CASES.map((c) => ({
  label: c.label,
  requests: [{ command: 'parse_chat_item', version: MEASURED_VERSION, title: c.title, name: c.name }],
  expected: [{ ok: true, ...c.expected }],
}));
// T9.2：呼叫者傳入聊天室種類（chatType）。
export const CHAT_TYPE_ITEM_CONTRACT_CASES: (ContractCase & { label: string })[] = CHAT_TYPE_ITEM_CASES.map((c) => ({
  label: c.label,
  requests: [{ command: 'parse_chat_item', version: MEASURED_VERSION, title: c.title, name: c.name, chatType: c.chatType }],
  expected: [{ ok: true, ...c.expected }],
}));
export const CHAT_TYPE_INVALID_CASE: ContractCase = {
  requests: [
    { command: 'parse_chat_item', version: MEASURED_VERSION, title: NAME, name: NAME, chatType: UNKNOWN_CHAT_TYPE },
    { command: 'parse_chat_item', version: MEASURED_VERSION, title: NAME, name: NAME, chatType: NON_STRING_CHAT_TYPE },
  ],
  expected: [invalidArg('chatType'), invalidArg('chatType')],
};
export const TITLE_MATCH_CASE: ContractCase = {
  requests: TITLE_CASES.map((c) => ({ command: 'match_title', version: MEASURED_VERSION, current: c.current, expected: c.expected })),
  expected: TITLE_CASES.map((c) => ({ ok: true, match: c.match })),
};
export const CHAT_KIND_CASE: ContractCase = {
  requests: CHAT_KIND_CASES.map((c) => ({ command: 'chat_kind', version: MEASURED_VERSION, name: c.name })),
  expected: CHAT_KIND_CASES.map((c) => ({ ok: true, chatKind: c.chatKind })),
};
export const CHAT_KIND_INVALID_CASE: ContractCase = {
  requests: [{ command: 'chat_kind', version: UNKNOWN_VERSION, name: '撥號' }, { command: 'chat_kind', version: MEASURED_VERSION }],
  expected: [undefined, 'uia_argument_invalid'],
};

// ── open_chat：Invoke 前看已開啟的聊天室 ──
const before = (matches: string[]) => ({ command: 'decide_before_open', opened: matches.map((match) => ({ match, chatKind: 'unknown' })) });
export const BEFORE_OPEN_ALLOW_CASE: ContractCase = {
  requests: [before([]), before(['none', 'none'])],
  expected: repeat(2, { ok: true, preexisting: null }),
};
export const BEFORE_OPEN_PREEXISTING_CASE: ContractCase = {
  requests: [before(['none', 'exact']), before(['group_suffix'])],
  expected: [{ ok: true, preexisting: 1 }, { ok: true, preexisting: 0 }],
};
export const BEFORE_OPEN_UNKNOWN_CASE: ContractCase = {
  requests: [before(['none', 'unknown'])],
  expected: [{ ok: false, code: 'uia_open_title_unknown' }],
};

// ── open_chat：標題相符的已開啟聊天室 ──
const decide = (opened: { match: string; chatKind: string }[]) => ({ command: 'decide_opened', opened });
export const OPENED_ACCEPT_CASE: ContractCase = {
  requests: [
    decide([{ match: 'exact', chatKind: 'one_to_one' }]),
    decide([{ match: 'exact', chatKind: 'unknown' }]),
    decide([{ match: 'group_suffix', chatKind: 'group' }]),
  ],
  expected: repeat(3, { ok: true, chosen: 0 }),
};
export const OPENED_WAIT_CASE: ContractCase = {
  requests: [decide([]), decide([{ match: 'group_suffix', chatKind: 'unknown' }])],
  expected: repeat(2, { ok: true, chosen: null }),
};
export const OPENED_KIND_MISMATCH_CASE: ContractCase = {
  requests: [decide([{ match: 'group_suffix', chatKind: 'one_to_one' }])],
  expected: [{ ok: false, code: 'uia_chat_kind_mismatch' }],
};
export const OPENED_AMBIGUOUS_CASE: ContractCase = {
  requests: [
    decide([{ match: 'group_suffix', chatKind: 'group' }, { match: 'group_suffix', chatKind: 'one_to_one' }]),
    decide([{ match: 'exact', chatKind: 'one_to_one' }, { match: 'exact', chatKind: 'one_to_one' }]),
  ],
  expected: repeat(2, { ok: false, code: 'uia_open_title_ambiguous', matched: 2 }),
};
export const OPENED_IGNORE_CASE: ContractCase = {
  requests: [
    decide([{ match: 'none', chatKind: 'group' }, { match: 'exact', chatKind: 'one_to_one' }]),
    decide([{ match: 'group_suffix', chatKind: 'group' }, { match: 'unknown', chatKind: 'unknown' }]),
  ],
  expected: [{ ok: true, chosen: 1 }, { ok: true, chosen: null }],
};
export const OPENED_MALFORMED_CASE: ContractCase = {
  requests: [{ command: 'decide_opened' }, decide([{ match: 'bogus', chatKind: 'group' }])],
  expected: repeat(2, invalidArg('opened')),
};

// ── 文字送出結果（一次輪詢）──
const TEXT = '測試訊息 Fake text';
const SEND_BASE = { command: 'decide_send_result', version: MEASURED_VERSION, text: TEXT, beforeCount: 3, beforeLast: 'Fake Person A, 早安, 上午 9:00' };
const poll = (fields: object) => ({ ...SEND_BASE, ...fields });
/** 送鍵前的最後一項移到倒數第二項（在最後新增了一項）。 */
const appended = { afterPrev: SEND_BASE.beforeLast };
const SENT = { ok: true, result: 'sent' };
const UNKNOWN = { ok: true, result: 'unknown' };
const FAILED = { ok: true, result: 'failed' };

export const SEND_SENT_CASE: ContractCase = {
  requests: [
    poll({ value: '', afterCount: 4, ...appended, afterLast: `${TEXT}, 上午 9:01`, timedOut: false }),
    poll({ value: '', afterCount: 4, ...appended, afterLast: `${TEXT}, 下午 12:01, 已讀`, timedOut: false }),
    poll({ value: '', beforeCount: 0, beforeLast: null, afterCount: 1, afterPrev: null, afterLast: `${TEXT}, 上午 9:01`, timedOut: false }),
  ],
  expected: repeat(3, SENT),
};
/** T8.2：英、日、韓文介面的時間欄與已讀欄。 */
export const SEND_OWN_SUFFIX_CASE: ContractCase = {
  requests: OWN_MESSAGE_SUFFIXES.map((suffix) => poll({ value: '', afterCount: 4, ...appended, afterLast: `${TEXT}, ${suffix}`, timedOut: false })),
  expected: EXPECTED_OWN_SUFFIX_RESPONSES,
};
export const SEND_NOT_OWN_SUFFIX_CASE: ContractCase = {
  requests: NOT_OWN_MESSAGE_SUFFIXES.map((suffix) => poll({ value: '', afterCount: 4, ...appended, afterLast: `${TEXT}, ${suffix}`, timedOut: true })),
  expected: EXPECTED_NOT_OWN_SUFFIX_RESPONSES,
};
export const SEND_INCOMING_CASE: ContractCase = {
  requests: [
    poll({ text: 'Fake Sender', value: '', afterCount: 4, ...appended, afterLast: 'Fake Sender, Incoming message, 上午 9:01', timedOut: true }),
    poll({ value: '', afterCount: 4, ...appended, afterLast: `${TEXT}, 不是時間`, timedOut: true }),
  ],
  expected: repeat(2, UNKNOWN),
};
export const SEND_LIST_UNCHANGED_CASE: ContractCase = {
  requests: [
    poll({ value: '', afterCount: 2, afterPrev: 'Fake Person A, 更早, 上午 8:00', afterLast: `${TEXT}, 上午 8:30`, timedOut: true }),
    poll({ value: '', afterCount: 3, afterPrev: 'Fake Person A, 更早, 上午 8:00', afterLast: `${TEXT}, 上午 8:30`, timedOut: true }),
    // 等長清單往下捲一格：[A, B, C] → [B, C, D]，D 是以前傳過的同一段文字（第 2 輪審查 P1-3 的重現資料）。
    poll({ value: '', afterCount: 3, ...appended, afterLast: `${TEXT}, 上午 9:01`, timedOut: true }),
    poll({ value: '', afterCount: 5, ...appended, afterLast: `${TEXT}, 上午 9:01`, timedOut: true }),
  ],
  expected: repeat(4, UNKNOWN),
};
export const SEND_KEEP_POLLING_CASE: ContractCase = {
  requests: [
    poll({ value: TEXT, afterCount: 3, afterLast: SEND_BASE.beforeLast, timedOut: false }),
    poll({ value: '', afterCount: 3, afterLast: SEND_BASE.beforeLast, timedOut: false }),
    poll({ value: '', afterCount: 4, ...appended, afterLast: 'Fake Person A, 另一則, 上午 9:01', timedOut: false }),
    poll({ value: null, afterCount: null, afterLast: null, timedOut: false }),
  ],
  expected: repeat(4, { ok: true, result: null }),
};
/** 跨日後第一則：LINE 先插入日期分隔項目（zh-TW／ja「2026年12月9日」、ko、en）再插入訊息，項目數多兩項（M5 §4.A 實測）。 */
const DATE_SEPARATORS = ['2026年12月9日', '2026년 12월 9일', 'December 9, 2026'];
const DATE_SEPARATOR_LABEL = DATE_SEPARATORS[0];
export const SEND_DATE_SEPARATOR_CASE: ContractCase = {
  requests: [
    ...DATE_SEPARATORS.map((label) => poll({ value: '', afterCount: 5, afterPrev2: SEND_BASE.beforeLast, afterPrev: label,
      afterLast: `${TEXT}, 上午 9:01`, timedOut: false })),
    poll({ value: '', beforeCount: 0, beforeLast: null, afterCount: 2, afterPrev2: null, afterPrev: DATE_SEPARATOR_LABEL,
      afterLast: `${TEXT}, 上午 9:01`, timedOut: false }),
    // 不是日期分隔、送鍵前的最後一項不在倒數第三、多了三項：都不算新增。
    poll({ value: '', afterCount: 5, afterPrev2: SEND_BASE.beforeLast, afterPrev: 'Fake Person A, 插話, 上午 9:00', afterLast: `${TEXT}, 上午 9:01`,
      timedOut: true }),
    poll({ value: '', afterCount: 5, afterPrev2: 'Fake Person A, 更早, 上午 8:00', afterPrev: DATE_SEPARATOR_LABEL, afterLast: `${TEXT}, 上午 9:01`,
      timedOut: true }),
    poll({ value: '', afterCount: 6, afterPrev2: SEND_BASE.beforeLast, afterPrev: DATE_SEPARATOR_LABEL, afterLast: `${TEXT}, 上午 9:01`,
      timedOut: true }),
  ],
  expected: [...repeat(4, SENT), ...repeat(3, UNKNOWN)],
};
export const SEND_FAILED_CASE: ContractCase = {
  requests: [poll({ value: TEXT, afterCount: 3, afterLast: SEND_BASE.beforeLast, timedOut: true })],
  expected: [FAILED],
};
export const SEND_TIMEOUT_UNKNOWN_CASE: ContractCase = {
  requests: [
    poll({ value: '', afterCount: 3, afterLast: SEND_BASE.beforeLast, timedOut: true }),
    poll({ value: 'someone typed', afterCount: 4, ...appended, afterLast: `${TEXT}, 上午 9:01`, timedOut: true }),
    poll({ value: null, afterCount: null, afterLast: null, timedOut: true }),
    poll({ value: '', afterCount: 3, beforeLast: `${TEXT}, 上午 9:01`, afterPrev: `${TEXT}, 上午 9:01`, afterLast: `${TEXT}, 上午 9:01`, timedOut: true }),
  ],
  expected: repeat(4, UNKNOWN),
};
export const SEND_INVALID_CASE: ContractCase = {
  requests: [poll({ text: 'line 1\nline 2', value: '', afterCount: 3, timedOut: false }), poll({ value: '', afterCount: 3 })],
  expected: [invalidArg('text'), invalidArg('timedOut')],
};

// ── 圖片與檔案送出結果（一次輪詢，T6.3）──
const { older, failedFile, mine, eight } = FAKE_MEDIA_MESSAGES;
// 尾端長度一律是 min(項目數, 8)（第 2 輪審查 P2）。
const MEDIA_BASE = { command: 'decide_media_result', version: MEASURED_VERSION, beforeCount: 1, beforeTail: [older] };
const mediaAppended = { afterCount: 2, afterTail: [older, mine] };
const mediaPoll = (fields: object) => ({ ...MEDIA_BASE, alertSeen: false, watchDone: false, timedOut: false, ...fields });

export const MEDIA_SENT_CASE: ContractCase = {
  requests: [
    mediaPoll({ media: 'file', value: '', ...mediaAppended }),
    mediaPoll({ media: 'file', value: '', ...mediaAppended, watchDone: true }),
    mediaPoll({ media: 'image', value: '', ...mediaAppended, watchDone: true }),
    mediaPoll({ media: 'image', value: '', beforeCount: 0, beforeTail: [], afterCount: 1, afterTail: [mine], watchDone: true }),
    mediaPoll({ media: 'image', value: '', beforeCount: 30, beforeTail: eight, afterCount: 31, afterTail: [...eight, mine], watchDone: true }),
  ],
  expected: [{ ok: true, result: null }, ...repeat(4, SENT)],
};
export const MEDIA_INSERTED_CASE: ContractCase = {
  requests: [
    mediaPoll({ media: 'image', value: '', beforeCount: 2, beforeTail: [older, failedFile], afterCount: 3, afterTail: [older, mine, failedFile],
      watchDone: true }),
    mediaPoll({ media: 'file', value: '', beforeCount: 3, beforeTail: [older, failedFile, failedFile], afterCount: 4,
      afterTail: [older, mine, failedFile, failedFile], watchDone: true }),
    mediaPoll({ media: 'file', value: '', beforeCount: 30, beforeTail: [...eight.slice(1), failedFile], afterCount: 31,
      afterTail: [...eight.slice(1), mine, failedFile], watchDone: true }),
  ],
  expected: repeat(3, SENT),
};
/** 跨日後第一則圖片、檔案：日期分隔在新項目的前一格，項目數多兩項。 */
export const MEDIA_DATE_SEPARATOR_CASE: ContractCase = {
  requests: [
    mediaPoll({ media: 'image', value: '', afterCount: 3, afterTail: [older, DATE_SEPARATOR_LABEL, mine], watchDone: true }),
    mediaPoll({ media: 'file', value: '', beforeCount: 2, beforeTail: [older, failedFile], afterCount: 4,
      afterTail: [older, DATE_SEPARATOR_LABEL, mine, failedFile], watchDone: true }),
    // 日期分隔不在新項目前一格、沒有日期分隔：不算。
    mediaPoll({ media: 'file', value: '', afterCount: 3, afterTail: [older, mine, DATE_SEPARATOR_LABEL], watchDone: true, timedOut: true }),
    mediaPoll({ media: 'file', value: '', afterCount: 3, afterTail: [older, failedFile, mine], watchDone: true, timedOut: true }),
  ],
  expected: [...repeat(2, SENT), ...repeat(2, UNKNOWN)],
};
const TWO = { beforeCount: 2, beforeTail: [older, failedFile], timedOut: true, watchDone: true, media: 'file', value: '' };
export const MEDIA_NOT_INSERTED_CASE: ContractCase = {
  requests: [
    mediaPoll({ ...TWO, afterCount: 3, afterTail: [failedFile, mine, older] }),
    mediaPoll({ ...TWO, afterCount: 2, afterTail: [failedFile, mine] }),
    mediaPoll({ ...TWO, afterCount: 4, afterTail: [older, mine, failedFile] }),
    mediaPoll({ ...TWO, afterCount: 3, afterTail: [mine, FAKE_MEDIA_MESSAGES.other, failedFile] }),
    // 往上捲動載入一則舊訊息：新的一項在最前面，和插入無法區分，不算（第 2 輪審查 P1）。
    mediaPoll({ ...TWO, afterCount: 3, afterTail: [FAKE_MEDIA_MESSAGES.olderLoaded, older, failedFile] }),
    mediaPoll({ ...TWO, beforeCount: 30, beforeTail: eight, afterCount: 31, afterTail: [FAKE_MEDIA_MESSAGES.olderLoaded, ...eight] }),
  ],
  expected: repeat(6, UNKNOWN),
};
export const MEDIA_INCOMPLETE_CASE: ContractCase = {
  requests: [
    mediaPoll({ media: 'file', value: '', beforeCount: 3, beforeTail: [], afterCount: 4, afterTail: [FAKE_MEDIA_MESSAGES.replaced], timedOut: true,
      watchDone: true }),
    mediaPoll({ media: 'file', value: '', beforeCount: 3, beforeTail: [older], afterCount: 4, afterTail: [older, mine], timedOut: true, watchDone: true }),
  ],
  expected: repeat(2, UNKNOWN),
};
export const MEDIA_ALERT_CASE: ContractCase = {
  requests: [mediaPoll({ media: 'file', value: '', ...mediaAppended, alertSeen: true })],
  expected: [FAILED],
};
export const MEDIA_TIMEOUT_CASE: ContractCase = {
  requests: [
    mediaPoll({ media: 'image', value: IMAGE_DRAFT_VALUE, afterCount: 1, afterTail: [older], timedOut: true, watchDone: true }),
    mediaPoll({ media: 'file', value: IMAGE_DRAFT_VALUE, afterCount: 1, afterTail: [older], timedOut: true, watchDone: true }),
    mediaPoll({ media: 'file', value: '', afterCount: 1, afterTail: [older], timedOut: true, watchDone: true }),
    mediaPoll({ media: 'image', value: null, afterCount: null, timedOut: true, watchDone: true }),
  ],
  expected: [FAILED, UNKNOWN, UNKNOWN, UNKNOWN],
};
export const MEDIA_INVALID_CASE: ContractCase = {
  requests: [
    mediaPoll({ value: '', ...mediaAppended }),
    mediaPoll({ media: 'video', value: '', ...mediaAppended }),
    mediaPoll({ media: 'file', value: '', ...mediaAppended, beforeTail: [1] }),
    mediaPoll({ media: 'file', value: '', ...mediaAppended, beforeTail: repeat(9, older) }),
    mediaPoll({ media: 'file', value: '', afterCount: 4 }),
    { ...MEDIA_BASE, media: 'file', value: '', ...mediaAppended, alertSeen: false, timedOut: false },
  ],
  expected: [
    invalidArg('media'), invalidArg('media'), invalidArg('beforeTail'), invalidArg('beforeTail'), invalidArg('afterTail'), invalidArg('watchDone'),
  ],
};

// ── 不打擾使用者（2026-12-09）：等閒置、途中有輸入就中止、送完還原前景 ──
const gate = (fields: object) => ({ command: 'decide_input_gate', ...fields });
export const INPUT_GATE_CASE: ContractCase = {
  requests: [
    gate({ now: 10000, lastInput: 7000, idleMs: 2000 }),
    gate({ now: 10000, lastInput: 9000, idleMs: 2000 }),
    gate({ now: 10000, lastInput: 9500, baseline: 7000, idleMs: 2000 }),
    gate({ now: 10000, lastInput: 7000, baseline: 7000, idleMs: 0 }),
    // tick 繞回：now 已繞過 0，相差 1796 ms，未滿 2000。
    gate({ now: 500, lastInput: 4294966000, idleMs: 2000 }),
    gate({ now: 3000, lastInput: 4294966000, idleMs: 2000 }),
  ],
  expected: [
    { ok: true, gate: 'proceed' }, { ok: true, gate: 'wait' }, { ok: true, gate: 'abort' }, { ok: true, gate: 'proceed' },
    { ok: true, gate: 'wait' }, { ok: true, gate: 'proceed' },
  ],
};
export const INPUT_GATE_INVALID_CASE: ContractCase = {
  requests: [
    gate({ lastInput: 7000, idleMs: 2000 }),
    gate({ now: -1, lastInput: 7000, idleMs: 2000 }),
    gate({ now: 10000, lastInput: 4294967296, idleMs: 2000 }),
    gate({ now: 10000, lastInput: 7000, baseline: 'x', idleMs: 2000 }),
    gate({ now: 10000, lastInput: 7000 }),
  ],
  expected: [invalidArg('now'), invalidArg('now'), invalidArg('lastInput'), invalidArg('baseline'), invalidArg('idleMs')],
};
/** 0.1.15 背景清字：輸入框內容是要打的字的子序列（中間掉字）才算自己的字。 */
const subsequence = (value: unknown, text: unknown) => ({ command: 'is_subsequence', value, text });
export const SUBSEQUENCE_CASE: ContractCase = {
  requests: [subsequence('fake abd', 'fake abcd'), subsequence('fake abcd', 'fake abcd'), subsequence('fake abxd', 'fake abcd'),
    subsequence('fake dcba', 'fake abcd'), subsequence('fake 😀', 'fake 😀👍'), subsequence('', 'fake')],
  expected: [
    { ok: true, subsequence: true }, { ok: true, subsequence: true }, { ok: true, subsequence: false },
    { ok: true, subsequence: false }, { ok: true, subsequence: true }, invalidArg('value'),
  ],
};
/** 聊天清單搜尋框最多 20 個 UTF-16 字元：超過時取前 20 個，最後一個是 emoji 前半時取 19 個（假名稱）。 */
const boxText = (text: unknown) => ({ command: 'search_box_text', text });
export const SEARCH_BOX_TEXT_CASE: ContractCase = {
  requests: [boxText('Fake & Group'), boxText('Fake Group Name 1234'), boxText('Fake & Group & Name 假名稱 討論區'),
    boxText('Fake Group Name 1234😀x'), boxText(''), boxText(3)],
  expected: [
    { ok: true, text: 'Fake & Group' }, { ok: true, text: 'Fake Group Name 1234' }, { ok: true, text: 'Fake & Group & Name ' },
    { ok: true, text: 'Fake Group Name 1234' }, invalidArg('text'), invalidArg('text'),
  ],
};
/** T11.6：OCR 在中日韓字之間插入的空白拿掉，英文單字之間的空白保留（假名稱）。 */
const ocrName = (text: unknown) => ({ command: 'normalize_ocr_name', text });
export const OCR_NAME_CASE: ContractCase = {
  requests: [ocrName('測 試 名 稱'), ocrName(' 假 名  Ab cd '), ocrName('Fake Name'), ocrName('假 Ab 名'), ocrName('   '), ocrName(3)],
  expected: [
    { ok: true, name: '測試名稱' }, { ok: true, name: '假名  Ab cd' }, { ok: true, name: 'Fake Name' }, { ok: true, name: '假 Ab 名' },
    invalidArg('text'), invalidArg('text'),
  ],
};
/** 0.1.38：基準之後有輸入時，游標沒動才算使用者的操作（移動滑鼠不算）。 */
const userInput = (tickChanged: unknown, baseline: unknown, now: unknown) => ({ command: 'counts_as_user_input', tickChanged, baseline, now });
export const USER_INPUT_CASE: ContractCase = {
  requests: [userInput(false, [1, 2], [1, 2]), userInput(true, [1, 2], [1, 2]), userInput(true, [1, 2], [-5, 2]), userInput(true, null, [1, 2]),
    userInput(true, [1.5, 2], [1, 2]), userInput('x', [1, 2], [1, 2])],
  expected: [
    { ok: true, userInput: false }, { ok: true, userInput: true }, { ok: true, userInput: false }, { ok: true, userInput: true },
    invalidArg('baseline'), invalidArg('tickChanged'),
  ],
};
/** 0.1.40：聊天清單搜尋結果（假名稱）→ 聊天區的列範圍。 */
const searchRange = (names: unknown) => ({ command: 'search_chat_range', version: MEASURED_VERSION, names });
export const SEARCH_RANGE_CASE: ContractCase = {
  requests: [
    searchRange(['聊天, 2, 關閉清單', 'fake A, hi, 下午 3:00', 'fake A, 3人', '訊息, 1, 關閉清單', 'fake A, hi, 下午 3:00']),
    searchRange(['訊息, 1, 關閉清單', 'fake B, hi, 下午 3:00']),
    searchRange(['fake A, hi, 下午 3:00']),
    searchRange([]),
    searchRange(['聊天, 3, 關閉清單', 'fake A, hi, 下午 3:00']),
  ],
  expected: [
    { ok: true, range: [1, 3] }, { ok: true, range: [1, 1] }, { ok: true, range: null }, { ok: true, range: null },
    { ok: false, code: 'uia_search_incomplete', expected: 3, listed: 1 },
  ],
};
/** 0.1.44：搜尋結果（假名稱）→「訊息」區的列範圍；「聊天」區在前面也找得到，沒有「訊息」區為 [0, 0]。 */
const messageRange = (names: unknown) => ({ command: 'search_message_range', version: MEASURED_VERSION, names });
export const MESSAGE_RANGE_CASE: ContractCase = {
  requests: [
    messageRange(['聊天, 1, 關閉清單', 'fake A, hi, 下午 3:00', '訊息, 2, 關閉清單', 'fake A, hi, 下午 3:00', 'fake B, 3人, yo, 下午 2:00']),
    messageRange(['訊息, 1, 關閉清單', 'fake B, hi, 下午 3:00']),
    messageRange(['聊天, 1, 關閉清單', 'fake A, hi, 下午 3:00']),
    messageRange(['fake A, hi, 下午 3:00']),
    messageRange(['訊息, 3, 關閉清單', 'fake A, hi, 下午 3:00']),
  ],
  expected: [
    { ok: true, range: [3, 5] }, { ok: true, range: [1, 2] }, { ok: true, range: [0, 0] }, { ok: true, range: null },
    { ok: false, code: 'uia_search_incomplete', expected: 3, listed: 1 },
  ],
};
const restore = (prevValid: unknown, prevIsLine: unknown, currentIsLine: unknown) => ({ command: 'decide_restore', prevValid, prevIsLine, currentIsLine });
export const RESTORE_CASE: ContractCase = {
  requests: [restore(true, false, true), restore(true, false, false), restore(true, true, true), restore(false, false, true), restore(true, false, 1)],
  expected: [
    { ok: true, restore: 'restore' }, { ok: true, restore: 'skip_user_moved' }, { ok: true, restore: 'skip_was_line' },
    { ok: true, restore: 'skip_invalid' }, invalidArg('currentIsLine'),
  ],
};

// ── 請求與回應契約 ──
export const ECHO_ID_CASE: ContractCase = {
  requests: [
    { id: 7, command: 'check_version', version: MEASURED_VERSION },
    '',
    { id: 'req-a', command: 'check_version', version: MEASURED_VERSION },
  ],
  expected: [
    { id: 7, ok: true, version: MEASURED_VERSION, profileVersion: MEASURED_VERSION, measured: true },
    { id: 'req-a', ok: true, version: MEASURED_VERSION, profileVersion: MEASURED_VERSION, measured: true },
  ],
};
export const MALFORMED_REQUEST_CASE: ContractCase = {
  requests: ['not json', '[1,2]', '{"version":"x"}', '{"id":{},"command":"error_codes"}', '{"command":""}'],
  expected: repeat(5, { ok: false, code: 'uia_request_invalid' }),
};
export const UNKNOWN_COMMAND_CASE: ContractCase = {
  requests: [{ command: 'send_text' }, { command: 'version' }, { command: 'find_chat', title: NAME }],
  expected: repeat(3, 'uia_command_unknown'),
};
export const MISSING_ARGUMENT_CASE: ContractCase = {
  requests: [
    { command: 'check_version' },
    { command: 'parse_chat_item', version: MEASURED_VERSION, name: NAME },
    { command: 'match_title', version: MEASURED_VERSION, current: NAME, expected: '   ' },
  ],
  expected: [invalidArg('version'), invalidArg('title'), invalidArg('expected')],
};
export const ERROR_CODES_REQUEST = { command: 'error_codes' };
export const ERROR_CODES_EXPECTED = [{ ok: true, codes: UIA_ERROR_CODES }];
export const UNKNOWN_STARTUP_ARGS = ['--unknown'];
/** 啟動參數錯誤的案例不送任何請求行。 */
export const NO_REQUEST_LINES: string[] = [];
/** LineUia.exe 正常結束的 exit code。 */
export const EXPECTED_EXIT_OK = 0;
/** 啟動參數：一般模式只指定白名單；--pure 只跑純函式。 */
export const whitelistArgs = (whitelist: string): string[] => ['--whitelist', whitelist];
export const pureArgs = (whitelist: string): string[] => ['--pure', ...whitelistArgs(whitelist)];
export const UNKNOWN_STARTUP_STATUS = 2;
export const UNKNOWN_STARTUP_EXPECTED = [{ ok: false, code: 'uia_argument_invalid' }];

// ── UIA 指令：找 LINE 之前就回應的檢查 ──
export const ARGUMENT_CHECK_CASE: ContractCase = {
  requests: [
    { command: 'find_chat' },
    { command: 'open_chat', title: NAME },
    { command: 'open_chat', title: NAME, index: -1 },
    { command: 'open_chat', title: NAME, index: 1.5 },
    { command: 'open_chat', title: NAME, index: 0, timeoutMs: 60_000 },
    { command: 'read_messages' },
    { command: 'read_messages', title: NAME, count: 0 },
    { command: 'read_messages', title: NAME, count: 201 },
    { command: 'check_version', version: MEASURED_VERSION },
    { command: 'check_state' },
    { command: 'set_text', title: NAME, text: 'a\tb' },
    { command: 'set_text', title: NAME, text: 'x'.repeat(10_001) },
    { command: 'send_enter', title: NAME },
    { command: 'check_result', title: NAME, text: 'hello' },
    { command: 'check_result', title: NAME, text: 'hello', beforeCount: 0, beforeLast: 5 },
    { command: 'check_result', title: NAME, text: 'hello', beforeCount: 0, timeoutMs: 60_000 },
    // T6.3：路徑、media 在碰 LINE 之前檢查；不存在的檔案回 uia_file_unreadable。
    { command: 'paste_image', title: NAME },
    { command: 'paste_image', title: NAME, path: 'fake.png' },
    { command: 'paste_image', title: NAME, path: 'C:\\Fake\\..\\fake.png' },
    { command: 'send_file', title: NAME, path: 'C:\\LineBridgeFakeMissing\\missing.pdf' },
    { command: 'send_file', title: NAME, path: 'C:\\LineBridgeFakeMissing\\missing.pdf', dialogTimeoutMs: 60_000 },
    { command: 'send_enter', title: NAME, media: 'file' },
    { command: 'check_result', title: NAME, media: 'image' },
    { command: 'check_result', title: NAME, media: 'file', beforeCount: 0, alertWatchMs: 60_000 },
    // 0.1.44：open_chat_by_message 的 query 只收一行、前後沒有空白、最多 20 字（搜尋框上限）。
    { command: 'open_chat_by_message', title: NAME },
    { command: 'open_chat_by_message', title: NAME, query: 'fake a\nb' },
    { command: 'open_chat_by_message', title: NAME, query: ' fake' },
    { command: 'open_chat_by_message', title: NAME, query: 'x'.repeat(21) },
  ],
  expected: [
    invalidArg('title'),
    invalidArg('index'),
    invalidArg('index'),
    invalidArg('index'),
    invalidArg('timeoutMs'),
    invalidArg('title'),
    invalidArg('count'),
    invalidArg('count'),
    { ok: false, code: 'uia_command_unknown' },
    invalidArg('title'),
    invalidArg('text'),
    invalidArg('text'),
    invalidArg('text'),
    invalidArg('beforeCount'),
    invalidArg('beforeLast'),
    invalidArg('timeoutMs'),
    invalidArg('path'),
    invalidArg('path'),
    invalidArg('path'),
    { ok: false, code: 'uia_file_unreadable' },
    invalidArg('dialogTimeoutMs'),
    invalidArg('media'),
    invalidArg('beforeTail'),
    invalidArg('alertWatchMs'),
    invalidArg('query'),
    invalidArg('query'),
    invalidArg('query'),
    invalidArg('query'),
  ],
};
export const VERSION_REQUEST = { command: 'version' };
