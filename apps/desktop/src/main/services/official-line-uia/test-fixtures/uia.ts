// T5.1 LineUia.exe 測試的假資料：假的聊天清單項目 Name、假標題、白名單路徑。不含任何真實聊天室名稱或訊息。
import { fileURLToPath } from 'node:url';

/** Built resource folder (scripts/build-line-uia.mjs): LineUia.exe, uia-whitelist.json, manifest.json. */
export const LINE_UIA_RESOURCE_ROOT = fileURLToPath(new URL('../../../../../dist/line-uia/v1', import.meta.url));
export const LINE_UIA_EXE = fileURLToPath(new URL('../../../../../dist/line-uia/v1/LineUia.exe', import.meta.url));
/** 正式白名單（native/line-uia/uia-whitelist.json，建置時複製到 dist/line-uia/v1）。 */
export const REAL_WHITELIST = fileURLToPath(new URL('../../../../../native/line-uia/uia-whitelist.json', import.meta.url));
/** 只列出假版本 99.0.0.1 的白名單：實測版本 26.6.0.4004 不在裡面。 */
export const OTHER_VERSION_WHITELIST = fileURLToPath(new URL('./uia-whitelist-other-version.json', import.meta.url));

export const MEASURED_VERSION = '26.6.0.4004';
export const UNKNOWN_VERSION = '26.7.0.9999';

/** T5.2 F3〈同名聊天室〉的顯示格式（和 src/main/index.ts 的 UIA_CONFIG 相同的值）。 */
export const FAKE_CONTENT_FORMAT = {
  separator: ', ',
  unreadCount: /^\d+$/,
  memberCount: /^\d+人$/,
  dateLabel: /^(\d{4})年(\d{1,2})月(\d{1,2})日$/,
  am: '上午',
  pm: '下午',
  read: '已讀',
};

/** 本機時區的時間（測試不依賴執行環境的時區）：2026-12-08 hh:mm。 */
export const localIso = (hours: number, minutes: number, day = 8): string => new Date(2026, 11, day, hours, minutes).toISOString();
export const FAKE_DATE_LABEL = '2026年12月8日';

/** LineUia.cs 的錯誤代碼清單（與 docs/review/evidence/T5.1.md 相同）。 */
export const UIA_ERROR_CODES = [
  'uia_request_invalid',
  'uia_command_unknown',
  'uia_argument_invalid',
  'uia_whitelist_unreadable',
  'uia_whitelist_invalid',
  'uia_line_not_running',
  'uia_line_version_unreadable',
  'uia_line_version_ambiguous',
  'uia_main_window_not_found',
  'uia_main_window_ambiguous',
  'uia_main_window_restore_unavailable',
  'uia_main_window_restore_timeout',
  'uia_main_window_restore_new_process',
  'uia_structure_mismatch',
  'uia_chat_tab_not_active',
  'uia_filter_not_found',
  'uia_filter_switch_failed',
  'uia_chat_not_found',
  'uia_search_unsupported',
  'uia_search_box_not_found',
  'uia_search_busy',
  'uia_search_click_failed',
  'uia_search_type_failed',
  'uia_search_no_result',
  'uia_search_incomplete',
  'uia_search_ambiguous',
  'uia_background_unavailable',
  'uia_call_unsupported',
  'uia_call_not_ringing',
  'uia_call_not_active',
  'uia_call_ambiguous',
  'uia_call_click_failed',
  'uia_call_join_not_found',
  'uia_call_confirm_not_found',
  'uia_call_button_not_found',
  'uia_call_answer_timeout',
  'uia_call_decline_timeout',
  'uia_call_hang_up_timeout',
  'uia_call_action_unavailable',
  'uia_candidate_changed',
  'uia_candidate_name_mismatch',
  'uia_open_title_preexisting',
  'uia_open_title_unknown',
  'uia_invoke_unavailable',
  'uia_invoke_failed',
  'uia_open_title_mismatch',
  'uia_open_title_ambiguous',
  'uia_chat_kind_mismatch',
  'uia_chat_not_open',
  'uia_title_not_found',
  'uia_message_chat_not_found',
  'uia_message_list_not_found',
  'uia_state_chat_not_found',
  'uia_state_not_chat_tab',
  'uia_state_input_not_found',
  'uia_state_draft_present',
  'uia_text_set_failed',
  'uia_text_mismatch',
  'uia_send_input_mismatch',
  'uia_send_focus_failed',
  'uia_send_window_invalid',
  'uia_send_target_changed',
  'uia_send_post_failed',
  'uia_user_active',
  'uia_user_input',
  // T6.3 送圖片、送檔案
  'uia_alert_preexisting',
  'uia_alert_close_failed',
  'uia_file_unreadable',
  'uia_image_unreadable',
  'uia_clipboard_busy',
  'uia_clipboard_changed',
  'uia_paste_focus_failed',
  'uia_paste_mismatch',
  'uia_paste_alert',
  'uia_file_button_not_found',
  'uia_file_dialog_preexisting',
  'uia_file_dialog_not_found',
  'uia_file_dialog_ambiguous',
  'uia_file_dialog_mismatch',
  'uia_file_dialog_button_mismatch',
  'uia_file_dialog_edit_not_found',
  'uia_file_dialog_text_mismatch',
  'uia_file_dialog_navigate_failed',
  'uia_file_dialog_open_failed',
  'uia_file_dialog_stuck',
  'uia_file_dialog_close_failed',
  'uia_delete_unsupported',
  'uia_delete_message_not_found',
  'uia_delete_message_ambiguous',
  'uia_delete_neighbor_mismatch',
  'uia_delete_not_visible',
  'uia_delete_click_failed',
  'uia_delete_menu_not_shown',
  'uia_delete_menu_mismatch',
  'uia_delete_dialog_mismatch',
  'uia_delete_confirm_mismatch',
  'uia_delete_result_unknown',
  'uia_delete_search_busy',
  'uia_delete_search_failed',
  'uia_delete_chat_lost',
  'uia_mention_unavailable',
  'uia_mention_not_found',
  'uia_mention_select_failed',
  'uia_element_unavailable',
  'uia_internal',
];

const NO_INFO = { exactName: false, isGroup: false, memberCount: null, unreadCount: null, dateLabel: null };

/**
 * 聊天清單項目 Name（uia-components.md §4 的格式；群組格式依 T5.1 同名實測：具名群組＝「名稱, N人, …」，
 * 未命名群組＝「成員1, 成員2, …, N人, …」）與預期的解析結果。chatName = title（沒有「N人」欄，或「N人」欄緊接在 title 後面）；「N人」欄前面還有其他欄位時名稱邊界不確定，chatName 為 null，那些欄位不回傳。
 */
export const CHAT_ITEM_CASES: { label: string; title: string; name: string; expected: Record<string, unknown> }[] = [
  {
    label: 'name only (no messages yet)',
    title: 'Fake Person A',
    name: 'Fake Person A',
    expected: { candidate: true, ...NO_INFO, exactName: true, chatName: 'Fake Person A' },
  },
  {
    label: '1:1 without unread',
    title: 'Fake Person A',
    name: 'Fake Person A, fake preview text, 2026年12月8日',
    expected: { candidate: true, ...NO_INFO, chatName: 'Fake Person A', dateLabel: '2026年12月8日' },
  },
  {
    label: '1:1 with unread count',
    title: 'Fake Person A',
    name: 'Fake Person A, 2, fake preview text, 上午 9:41',
    expected: { candidate: true, ...NO_INFO, chatName: 'Fake Person A', unreadCount: 2, dateLabel: '上午 9:41' },
  },
  {
    label: 'preview made of digits is not an unread count when only two fields follow',
    title: 'Fake Person A',
    name: 'Fake Person A, 123, 昨天',
    expected: { candidate: true, ...NO_INFO, chatName: 'Fake Person A', dateLabel: '昨天' },
  },
  {
    label: 'digit-only preview after an unread count is parsed by field position',
    title: 'Fake Person A',
    name: 'Fake Person A, 2, 987654, 2026年12月8日',
    expected: { candidate: true, ...NO_INFO, chatName: 'Fake Person A', unreadCount: 2, dateLabel: '2026年12月8日' },
  },
  {
    label: 'named group: N人 right after the name',
    title: 'Fake Group B',
    name: 'Fake Group B, 3人, fake preview, 2026年12月7日',
    expected: { candidate: true, ...NO_INFO, chatName: 'Fake Group B', isGroup: true, memberCount: 3, dateLabel: '2026年12月7日' },
  },
  {
    label: 'named group without messages ends with N人',
    title: 'Fake Group B',
    name: 'Fake Group B, 12人',
    expected: { candidate: true, ...NO_INFO, chatName: 'Fake Group B', isGroup: true, memberCount: 12 },
  },
  {
    label: 'unnamed group searched by its full member list',
    title: 'Fake Member 1, Fake Member 2, Fake Member 3',
    name: 'Fake Member 1, Fake Member 2, Fake Member 3, 3人, fake preview, 2026年12月7日',
    expected: {
      candidate: true,
      ...NO_INFO,
      chatName: 'Fake Member 1, Fake Member 2, Fake Member 3',
      isGroup: true,
      memberCount: 3,
      dateLabel: '2026年12月7日',
    },
  },
  {
    label: 'unnamed group whose first member has the title is a candidate whose name is uncertain (chatName null)',
    title: 'Fake Person A',
    name: 'Fake Person A, Fake Person A, Fake Member 2, 3人, fake preview, 2026年12月7日',
    expected: { candidate: true, ...NO_INFO, chatName: null, isGroup: true, memberCount: 3, dateLabel: '2026年12月7日' },
  },
  {
    label: '1:1 preview containing the separator and an N人 field is not returned as part of a name',
    title: 'Fake Person A',
    name: 'Fake Person A, fake private preview, 3人, 昨天',
    expected: { candidate: true, ...NO_INFO, chatName: null, isGroup: true, memberCount: 3, dateLabel: '昨天' },
  },
  {
    label: 'title that itself contains the separator',
    title: 'Fake, Comma Room',
    name: 'Fake, Comma Room, fake preview, 2026年12月6日',
    expected: { candidate: true, ...NO_INFO, chatName: 'Fake, Comma Room', dateLabel: '2026年12月6日' },
  },
  // T8.2：英、日、韓文介面（names-by-language.md 實測格式）。
  {
    label: 'en: the date "December 8, 2026" spans two fields and is one date label',
    title: 'Fake Person A',
    name: 'Fake Person A, fake preview text, December 8, 2026',
    expected: { candidate: true, ...NO_INFO, chatName: 'Fake Person A', dateLabel: 'December 8, 2026' },
  },
  {
    label: 'en: named group with "N people", unread count and a two-field date',
    title: 'Fake Group B',
    name: 'Fake Group B, 2, 3 people, fake preview, December 7, 2026',
    expected: { candidate: true, ...NO_INFO, chatName: 'Fake Group B', isGroup: true, memberCount: 3, unreadCount: 2,
      dateLabel: 'December 7, 2026' },
  },
  {
    label: 'en: a numeric preview before a two-field date is a preview, not an unread count',
    title: 'Fake Person A',
    name: 'Fake Person A, 123, December 8, 2026',
    expected: { candidate: true, ...NO_INFO, chatName: 'Fake Person A', dateLabel: 'December 8, 2026' },
  },
  {
    label: 'en: unread count, numeric preview and a two-field date',
    title: 'Fake Person A',
    name: 'Fake Person A, 2, 123, December 8, 2026',
    expected: { candidate: true, ...NO_INFO, chatName: 'Fake Person A', unreadCount: 2, dateLabel: 'December 8, 2026' },
  },
  {
    label: 'en: a time label stays one field',
    title: 'Fake Person A',
    name: 'Fake Person A, fake preview text, 3:09 PM',
    expected: { candidate: true, ...NO_INFO, chatName: 'Fake Person A', dateLabel: '3:09 PM' },
  },
  {
    label: 'ko: named group with "N명"',
    title: 'Fake Group B',
    name: 'Fake Group B, 3명, fake preview, 오후 3:09',
    expected: { candidate: true, ...NO_INFO, chatName: 'Fake Group B', isGroup: true, memberCount: 3, dateLabel: '오후 3:09' },
  },
  {
    label: 'longer name with the same prefix is not a candidate',
    title: 'Fake Person A',
    name: 'Fake Person AB, fake preview, 2026年12月8日',
    expected: { candidate: false },
  },
  {
    label: 'title appearing later in the name is not a candidate',
    title: 'Fake Person A',
    name: 'Fake Group C, Fake Person A, 2人',
    expected: { candidate: false },
  },
];

/** 標題列通話鈕 Name → 聊天室類型（research-filter-group.md B；LINE 介面文字，不是聊天室名稱）。 */
export const CHAT_KIND_CASES: { name: string; chatKind: string }[] = [
  { name: '撥號', chatKind: 'one_to_one' },
  { name: '開始通話', chatKind: 'group' },
  // T8.2：英、日、韓文介面。
  { name: 'Call', chatKind: 'one_to_one' },
  { name: 'Start a call', chatKind: 'group' },
  { name: '発信', chatKind: 'one_to_one' },
  { name: '音声通話・ビデオ通話', chatKind: 'group' },
  { name: '통화', chatKind: 'one_to_one' },
  { name: '음성/영상통화', chatKind: 'group' },
  { name: 'call', chatKind: 'unknown' },
  { name: '', chatKind: 'unknown' },
  { name: 'Fake Person A', chatKind: 'unknown' },
];

/** 目前聊天室標題比對（F3〈元素路徑〉；群組標題 = 名稱, N人）。 */
export const TITLE_CASES: { current: string; expected: string; match: string }[] = [
  { current: 'Fake Person A', expected: 'Fake Person A', match: 'exact' },
  { current: 'Fake Member 1, Fake Member 2, 3人', expected: 'Fake Member 1, Fake Member 2', match: 'group_suffix' },
  { current: 'Fake Group B, 5人', expected: 'Fake Group B', match: 'group_suffix' },
  { current: 'Fake Group B, extra, 5人', expected: 'Fake Group B', match: 'none' },
  { current: 'Fake Group B, not a count', expected: 'Fake Group B', match: 'none' },
  { current: 'Fake Person AB', expected: 'Fake Person A', match: 'none' },
  // T8.2：英、日、韓文介面的人數欄。
  { current: 'Fake Group B, 3 people', expected: 'Fake Group B', match: 'group_suffix' },
  { current: 'Fake Group B, 3명', expected: 'Fake Group B', match: 'group_suffix' },
  { current: 'Fake Group B, 3 persons', expected: 'Fake Group B', match: 'none' },
  // 標題列 Name 是 HTML 編碼過的：先解碼再比對。
  { current: 'Fake &amp; Community, 2145人', expected: 'Fake & Community', match: 'group_suffix' },
  { current: 'Fake &lt;Q&gt; &quot;A&quot; &#39;B&#39;', expected: 'Fake <Q> "A" \'B\'', match: 'exact' },
  { current: 'Fake &amp;amp; Name', expected: 'Fake &amp; Name', match: 'exact' },
];

/**
 * T8.2：把真實白名單的某個欄位改掉，做成不合格的白名單（Name 清單為空、清單裡有空字串、1:1 和群組的 Name 重疊）。
 * 回傳 [說明, 改過的白名單 JSON]。
 */
export function invalidNameWhitelists(realWhitelistJson: string): [string, string][] {
  const variant = (label: string, edit: (profile: Record<string, unknown>) => void): [string, string] => {
    const root = JSON.parse(realWhitelistJson) as { versions: Record<string, Record<string, unknown>> };
    const profile = root.versions[MEASURED_VERSION];
    if (!profile) throw Object.assign(new Error('fixture: measured version missing'), { code: 'FIXTURE_VERSION_MISSING' });
    edit(profile);
    return [label, JSON.stringify(root)];
  };
  return [
    variant('an empty name list', (p) => { p['sendFileName'] = []; }),
    variant('an empty name in the list', (p) => { p['filterAllName'] = ['全部', '']; }),
    variant('a name that is both 1:1 and group', (p) => {
      p['chatKind'] = { class: 'LcImage', oneToOne: ['撥號', 'Call'], group: ['開始通話', 'Call'] };
    }),
  ];
}

/**
 * T9.2：把真實白名單的聊天室種類區塊（chatTypes、chatTypeKinds）改掉，做成不合格的白名單。
 * 回傳 [說明, 改過的白名單 JSON]。
 */
export function invalidChatTypeWhitelists(realWhitelistJson: string): [string, string][] {
  const variant = (label: string, edit: (profile: Record<string, unknown>) => void): [string, string] => {
    const root = JSON.parse(realWhitelistJson) as { versions: Record<string, Record<string, unknown>> };
    const profile = root.versions[MEASURED_VERSION];
    if (!profile) throw Object.assign(new Error('fixture: measured version missing'), { code: 'FIXTURE_VERSION_MISSING' });
    edit(profile);
    return [label, JSON.stringify(root)];
  };
  return [
    variant('no chat type block', (p) => { delete p['chatTypes']; }),
    variant('no chat type kinds', (p) => { delete p['chatTypeKinds']; }),
    variant('a chat type mapped to a kind that is not listed', (p) => {
      p['chatTypes'] = { direct: 'personal', group: 'fake-missing-kind' };
    }),
    variant('a kind without listTrailingFields', (p) => {
      p['chatTypeKinds'] = { personal: { listMemberCount: null }, group: { listMemberCount: '^(\\d+)人$', listTrailingFields: 0 } };
      p['chatTypes'] = { direct: 'personal', group: 'group' };
    }),
    variant('listMemberFirst that is not a boolean', (p) => {
      p['chatTypeKinds'] = { community: { listMemberCount: '^(\\d+)$', listTrailingFields: 1, listMemberFirst: 'yes' } };
      p['chatTypes'] = { community: 'community' };
    }),
    variant('listMemberFirst without a member count pattern', (p) => {
      p['chatTypeKinds'] = { personal: { listMemberCount: null, listTrailingFields: 0, listMemberFirst: true } };
      p['chatTypes'] = { direct: 'personal' };
    }),
    variant('a member count pattern without a number group', (p) => {
      p['chatTypeKinds'] = { personal: { listMemberCount: '^\\d+人$', listTrailingFields: 0 } };
      p['chatTypes'] = { direct: 'personal' };
    }),
  ];
}

/**
 * T9.2：呼叫者傳入聊天室種類（DB chatType）時的聊天清單項目 Name 與預期的解析結果（實測格式：uia-chat-types.md §1）。
 * 社群：「名稱, N, 預覽, 日期, 社群說明」（人數沒有「人」，結尾多社群說明）；thread 和 community 同一種類，room 和 group 同一種類。
 * 個人沒有自己的人數欄：同一份清單上的同名群組照樣認得「N人」（和不傳種類時相同）。
 */
export const CHAT_TYPE_ITEM_CASES: { label: string; chatType: string; title: string; name: string; expected: Record<string, unknown> }[] = [
  {
    label: 'community: the bare number after the name is the member count and the trailing description is dropped',
    chatType: 'community',
    title: 'Fake Community C',
    name: 'Fake Community C, 84, fake preview, 2026年12月8日, fake community description',
    expected: { candidate: true, ...NO_INFO, chatName: 'Fake Community C', isGroup: true, memberCount: 84, dateLabel: '2026年12月8日' },
  },
  {
    label: 'community: a member count with a thousands separator',
    chatType: 'community',
    title: 'Fake & Community D',
    name: 'Fake & Community D, 2,145, fake preview, 2026年12月8日, fake community description',
    expected: { candidate: true, ...NO_INFO, chatName: 'Fake & Community D', isGroup: true, memberCount: 2145, dateLabel: '2026年12月8日' },
  },
  {
    label: 'community: two leading numbers (unread and member, or member and a numeric preview) leave both counts unknown',
    chatType: 'community',
    title: 'Fake Community C',
    name: 'Fake Community C, 2, 84, fake preview, 上午 9:41, fake community description',
    expected: { candidate: true, ...NO_INFO, chatName: 'Fake Community C', dateLabel: '上午 9:41' },
  },
  {
    label: 'community: a preview that starts with a number and contains the separator does not become the member count',
    chatType: 'community',
    title: 'Fake Community C',
    name: 'Fake Community C, 84, 123, fake preview, 2026年12月8日, fake community description',
    expected: { candidate: true, ...NO_INFO, chatName: 'Fake Community C', dateLabel: '2026年12月8日' },
  },
  {
    label: 'community: a numeric field in the preview is not the member count',
    chatType: 'community',
    title: 'Fake Community C',
    name: 'Fake Community C, 84, fake preview, 123, 2026年12月8日, fake community description',
    expected: { candidate: true, ...NO_INFO, chatName: 'Fake Community C', isGroup: true, memberCount: 84, dateLabel: '2026年12月8日' },
  },
  {
    label: 'community: a preview made only of digits is not the member count',
    chatType: 'community',
    title: 'Fake Community C',
    name: 'Fake Community C, 84, 123, 2026年12月8日, fake community description',
    expected: { candidate: true, ...NO_INFO, chatName: 'Fake Community C', isGroup: true, memberCount: 84, dateLabel: '2026年12月8日' },
  },
  {
    label: 'community: a later numeric field after a text preview is not the member count',
    chatType: 'community',
    title: 'Fake Community C',
    name: 'Fake Community C, 84, fake preview, 456, 上午 9:41, fake community description',
    expected: { candidate: true, ...NO_INFO, chatName: 'Fake Community C', isGroup: true, memberCount: 84, dateLabel: '上午 9:41' },
  },
  {
    label: 'thread uses the community format',
    chatType: 'thread',
    title: 'Fake Community C',
    name: 'Fake Community C, 84, fake preview, 2026年12月8日, fake community description',
    expected: { candidate: true, ...NO_INFO, chatName: 'Fake Community C', isGroup: true, memberCount: 84, dateLabel: '2026年12月8日' },
  },
  {
    label: 'community: too few fields to drop the description leaves the name uncertain',
    chatType: 'community',
    title: 'Fake Community C',
    name: 'Fake Community C, fake community description',
    expected: { candidate: true, ...NO_INFO, chatName: null },
  },
  {
    label: 'direct: same as without a chat type',
    chatType: 'direct',
    title: 'Fake Person A',
    name: 'Fake Person A, 2, fake preview text, 上午 9:41',
    expected: { candidate: true, ...NO_INFO, chatName: 'Fake Person A', unreadCount: 2, dateLabel: '上午 9:41' },
  },
  {
    label: 'direct: a same-name group on the list still shows its N人 field',
    chatType: 'direct',
    title: 'Fake Group B',
    name: 'Fake Group B, 3人, fake preview, 2026年12月7日',
    expected: { candidate: true, ...NO_INFO, chatName: 'Fake Group B', isGroup: true, memberCount: 3, dateLabel: '2026年12月7日' },
  },
  {
    label: 'room uses the group format',
    chatType: 'room',
    title: 'Fake Group B',
    name: 'Fake Group B, 3人, fake preview, 2026年12月7日',
    expected: { candidate: true, ...NO_INFO, chatName: 'Fake Group B', isGroup: true, memberCount: 3, dateLabel: '2026年12月7日' },
  },
];
/** 白名單沒有的 chatType，與不是字串的 chatType。 */
export const UNKNOWN_CHAT_TYPE = 'fake_unknown_type';
export const NON_STRING_CHAT_TYPE = 3;

/** T8.2：各語言介面下自己送出的訊息項目結尾（時間欄[, 已讀欄]），送出結果判斷要認得。 */
export const OWN_MESSAGE_SUFFIXES: readonly string[] = [
  '上午 9:01', '下午 12:01, 已讀', '下午 1:05, 已讀 3',
  '3:09 PM', '11:23 AM, Read',
  '午後 3:09', '午前 7:26, 既読',
  '오후 3:09', '오전 7:26, 읽음',
];
/** 不是時間欄或已讀欄的結尾：送出結果判斷不能當成自己的訊息。 */
export const NOT_OWN_MESSAGE_SUFFIXES: readonly string[] = ['PM 3:09', '3:09PM', '15:09', '오후 3:09, Readed', '3:09 PM, 既読済'];
/** OWN／NOT_OWN_MESSAGE_SUFFIXES 各自的預期回應（順序對應）。 */
export const EXPECTED_OWN_SUFFIX_RESPONSES = OWN_MESSAGE_SUFFIXES.map(() => ({ ok: true, result: 'sent' }));
export const EXPECTED_NOT_OWN_SUFFIX_RESPONSES = NOT_OWN_MESSAGE_SUFFIXES.map(() => ({ ok: true, result: 'unknown' }));
/** Name 清單不合格的白名單：check_version 的預期回應。 */
export const EXPECTED_WHITELIST_INVALID_RESPONSES = [{ ok: false, code: 'uia_whitelist_invalid' }];
