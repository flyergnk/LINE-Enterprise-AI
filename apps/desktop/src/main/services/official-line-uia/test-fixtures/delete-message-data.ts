// F3〈刪除訊息〉delete_message 的測試資料。全部是假資料（假的聊天室、發話者、訊息）。只留 UIA 模組與 LineUia --pure 契約測試用的部分。

const VERSION = '26.6.0.4004';

/** deleteActionCode：LineUia 或 uia-client 的代碼 → 刪除工具的代碼。 */
export const DELETE_ACTION_CODE_CASES: Array<[string, string]> = [
  ['uia_delete_message_not_found', 'delete_action_failed'],
  ['uia_delete_menu_mismatch', 'delete_action_failed'],
  ['uia_delete_dialog_mismatch', 'delete_action_failed'],
  ['uia_delete_unsupported', 'delete_action_failed'],
  ['uia_client_spawn_failed', 'delete_action_failed'],
  ['uia_delete_confirm_mismatch', 'delete_action_unknown'],
  ['uia_delete_result_unknown', 'delete_action_unknown'],
  ['uia_client_timeout', 'delete_action_unknown'],
  ['uia_client_bad_response', 'delete_action_unknown'],
];

/** deleteSearchQuery：[訊息原文, 最大長度, 預期搜尋字]。 */
export const DELETE_SEARCH_QUERY_CASES: Array<[string, number, string | null]> = [
  ['fake one line', 100, 'fake one line'],
  ['\n  fake first line  \nfake second line', 100, 'fake first line'],
  ['fake long text', 4, 'fake'],
  ['假的中文訊息', 3, '假的中'],
  ['   \n \n', 100, null],
];

/** LineUia --pure decide_delete_match、decide_delete_menu。 */
export const DELETE_PURE_REQUESTS = [
  { command: 'decide_delete_match', version: VERSION, names: ['fake own, 下午 9:01'],
    items: ['Fake A, fake own, 下午 8:59', 'fake own, 下午 9:01, 已讀 3', 'Fake B, fake own, 下午 9:02'] },
  { command: 'decide_delete_match', version: VERSION, names: ['fake own, 下午 9:01'], items: ['fake own, 下午 9:01, 已讀'] },
  { command: 'decide_delete_match', version: VERSION, names: ['Fake A, x, 下午 8:59'], items: ['Fake A, x, 下午 8:59', 'Fake A, x, 下午 8:59'] },
  { command: 'decide_delete_match', version: VERSION, names: ['Fake A, y, 下午 8:59'], items: ['Fake A, x, 下午 8:59'] },
  { command: 'decide_delete_menu', version: VERSION, own: false, items: ['回覆', '複製', '刪除', '檢舉'] },
  { command: 'decide_delete_menu', version: VERSION, own: true, items: ['回覆', '收回', '刪除'] },
  { command: 'decide_delete_menu', version: VERSION, own: true, items: ['回覆', '刪除', '檢舉'] },
  { command: 'decide_delete_menu', version: VERSION, own: false, items: ['回覆', '檢舉'] },
  { command: 'decide_delete_match', version: VERSION, names: [], items: [] },
  // 相鄰訊息：上方跳過日期列、下方去掉已讀欄後對上。
  { command: 'decide_delete_neighbors', version: VERSION, index: 2, prevNames: ['Fake A, older, 下午 8:58'], nextNames: ['fake newer, 下午 9:03'],
    items: ['Fake A, older, 下午 8:58', '今天', 'Fake B, target, 下午 9:00', 'fake newer, 下午 9:03, 已讀 2'] },
  { command: 'decide_delete_neighbors', version: VERSION, index: 1, prevNames: ['Fake A, older, 下午 8:58'],
    items: ['Fake C, other, 下午 8:58', 'Fake B, target, 下午 9:00'] },
  { command: 'decide_delete_neighbors', version: VERSION, index: 0, prevNames: ['Fake A, older, 下午 8:58'], nextNames: ['fake newer, 下午 9:03'],
    items: ['Fake B, target, 下午 9:00'] },
  { command: 'decide_delete_neighbors', version: VERSION, index: 0, prevNames: ['Fake A, older, 下午 8:58'],
    items: ['Fake B, target, 下午 9:00'] },
];
export const DELETE_PURE_EXPECTED = [
  { ok: true, index: 1, ambiguous: false },
  { ok: true, index: 0, ambiguous: false },
  { ok: true, index: null, ambiguous: true },
  { ok: true, index: null, ambiguous: false },
  { ok: true, menuOk: true },
  { ok: true, menuOk: true },
  { ok: true, menuOk: false },
  { ok: true, menuOk: false },
  { ok: false, code: 'uia_argument_invalid', argument: 'names' },
  { ok: true, neighborsOk: true },
  { ok: true, neighborsOk: false },
  { ok: true, neighborsOk: false },
  { ok: true, neighborsOk: true },
];

const FORMAT = {
  separator: ', ', unreadCount: /^\d+$/, memberCount: /^\d+人$/, dateLabel: /^(\d{4})年(\d{1,2})月(\d{1,2})日$/,
  am: '上午', pm: '下午', read: '已讀', reply: '{sender}回覆{quotedSender}的訊息。{quotedSender}的原始訊息：{quotedText}。回覆內容：{text}。',
};
export const DELETE_NAME_FORMAT = FORMAT;

const message = (over: Partial<ListedMessageFixture>): ListedMessageFixture => ({
  own: false, senderName: 'Fake A', kind: 'text', text: 'fake text', recalled: false, occurredAt: '2026-01-02T12:30:00.000Z', reply: null, ...over,
});
interface ListedMessageFixture {
  own: boolean; senderName: string | null; kind: string; text: string | null; recalled: boolean; occurredAt: string;
  reply: { senderName: string | null; text: string | null; kind: string } | null;
}

/** listedMessageNames：DB 訊息 → 預期 Name（時間依 Asia/Taipei：12:30Z → 下午 8:30）。 */
export const LISTED_NAME_CASES: Array<[ListedMessageFixture, string[]]> = [
  [message({}), ['Fake A, fake text, 下午 8:30']],
  [message({ own: true }), ['fake text, 下午 8:30, 已讀', 'fake text, 下午 8:30']],
  [message({ reply: { senderName: 'Fake B', text: 'fake quoted', kind: 'text' } }),
    ['Fake A回覆Fake B的訊息。Fake B的原始訊息：fake quoted。回覆內容：fake text。, 下午 8:30']],
  [message({ reply: { senderName: null, text: null, kind: 'unknown' } }), []],
  [message({ own: true, reply: { senderName: 'Fake B', text: 'fake quoted', kind: 'text' } }), []],
  [message({ kind: 'image', text: null }), []],
  [message({ recalled: true }), []],
];

/** deleteNeighborNames：新到舊的訊息、目標 index → 上下相鄰的預期 Name。 */
export const NEIGHBOR_CASES: Array<[ListedMessageFixture[], number, { prev: string[] | null; next: string[] | null }]> = [
  [[message({ text: 'newer' }), message({ text: 'gone', recalled: true }), message({ text: 'target' }), message({ kind: 'image', text: null })], 2,
    { prev: null, next: ['Fake A, newer, 下午 8:30'] }],
  [[message({ text: 'target' }), message({ text: 'older', senderName: 'Fake C' })], 0,
    { prev: ['Fake C, older, 下午 8:30'], next: null }],
];
