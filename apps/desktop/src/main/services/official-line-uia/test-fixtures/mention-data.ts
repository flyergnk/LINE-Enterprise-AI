// F3〈標註〉的假資料。只留 LineUia --pure 契約測試用的部分。
const VERSION = '26.6.0.4004';
/** 輸入框裡標註的占位字 U+FFFC。 */
const MARK = String.fromCharCode(0xfffc);

/** LineUia --pure mention_input_value（與 planMentions 相同的輸入框規則）及參數檢查、decide_send_result 的 inputText。 */
export const MENTION_PURE_REQUESTS = [
  { command: 'mention_input_value', text: '@amy 收到', mentions: [{ start: 0, end: 4, name: 'Amy' }] },
  { command: 'mention_input_value', text: '請 @小明,@Bob 看', mentions: [{ start: 2, end: 5, name: '小明' }, { start: 6, end: 10, name: 'Bob' }] },
  { command: 'mention_input_value', text: '沒有標註' },
  // name 和 @ 後面的文字不同、範圍重疊：參數錯誤。
  { command: 'mention_input_value', text: '@amy 收到', mentions: [{ start: 0, end: 4, name: 'Ann' }] },
  { command: 'mention_input_value', text: '@a@b', mentions: [{ start: 0, end: 2, name: 'a' }, { start: 1, end: 3, name: 'a' }] },
  // 時限到了輸入框還是標註後的 Value：failed（不是 text）。
  { command: 'decide_send_result', version: VERSION, text: '@Amy 收到', inputText: `${MARK} 收到`, value: `${MARK} 收到`, beforeCount: 1,
    beforeLast: 'old, 下午 9:00', afterCount: 1, afterLast: 'old, 下午 9:00', timedOut: true },
  // 新增一項「@成員名稱 …, 時間」：sent。
  { command: 'decide_send_result', version: VERSION, text: '@Amy 收到', inputText: `${MARK} 收到`, value: '', beforeCount: 1,
    beforeLast: 'old, 下午 9:00', afterCount: 2, afterPrev: 'old, 下午 9:00', afterLast: '@Amy 收到, 下午 9:01', timedOut: false },
];
export const MENTION_PURE_EXPECTED = [
  { ok: true, value: `${MARK} 收到` },
  { ok: true, value: `請 ${MARK},${MARK} 看` },
  { ok: true, value: '沒有標註' },
  { ok: false, code: 'uia_argument_invalid', argument: 'mentions' },
  { ok: false, code: 'uia_argument_invalid', argument: 'mentions' },
  { ok: true, result: 'failed' },
  { ok: true, result: 'sent' },
];
