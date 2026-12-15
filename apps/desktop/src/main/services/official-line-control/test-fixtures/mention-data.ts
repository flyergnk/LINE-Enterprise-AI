// Fake data of the mention component tests. Ports of LineBridge tests/fixtures/mention-data.ts (the resolve cases copy LINEJS agent-mentions.test.ts).
const mid = (n: number): string => `u${n.toString(16).padStart(32, '0')}`;
const member = (n: number, name: string) => ({ mid: mid(n), name });
const SELF = mid(999);
/** The placeholder character of a mention in the input box (U+FFFC). */
const MARK = String.fromCharCode(0xfffc);

export interface ResolveCase {
  text: string;
  candidates: { mid: string; name: string }[];
  chatType?: string;
  /** The text of each mention and its user id. */
  expected: { slice: string; userId: string }[];
}

export const RESOLVE_CASES: ResolveCase[] = [
  { text: '好的 @小明 這樣可以嗎', candidates: [member(1, '小明'), member(2, '小華')], expected: [{ slice: '@小明', userId: mid(1) }] },
  { text: 'hi @AMY, done', candidates: [member(1, '  amy ')], expected: [{ slice: '@AMY', userId: mid(1) }] },
  { text: '@Amy Lin 你好，@Amy 也看一下，@王(小明) 請看', candidates: [member(1, 'Amy'), member(2, 'Amy Lin'), member(3, '王(小明)')],
    expected: [{ slice: '@Amy Lin', userId: mid(2) }, { slice: '@Amy', userId: mid(1) }, { slice: '@王(小明)', userId: mid(3) }] },
  { text: '@小明明 你好 @小華', candidates: [member(1, '小明明'), member(2, '小明明'), member(3, '小明'), member(4, '小華')],
    expected: [{ slice: '@小華', userId: mid(4) }] },
  { text: '@不存在 你好', candidates: [member(1, '小明')], expected: [] },
  { text: '@Bot Helper 我在', candidates: [{ mid: SELF, name: 'Bot Helper' }, member(1, 'Bot')], expected: [] },
  { text: '@小明', candidates: [{ mid: 'c-group', name: '小明' }, { mid: '成員 1234', name: '小明' }], expected: [] },
  { text: '@Amy', candidates: [{ mid: `p${'1'.repeat(32)}`, name: 'Amy' }], chatType: 'community',
    expected: [{ slice: '@Amy', userId: `p${'1'.repeat(32)}` }] },
  { text: '@Amyx', candidates: [member(1, 'Amy')], expected: [] },
  { text: 'mail me at x@Amy.com', candidates: [member(1, 'Amy')], expected: [] },
  { text: '```ts\n@小明\n```\n@小明', candidates: [member(1, '小明')], expected: [{ slice: '@小明', userId: mid(1) }] },
  { text: '😀😀 @小明 👍 @Bob', candidates: [member(1, '小明'), member(2, 'Bob')],
    expected: [{ slice: '@小明', userId: mid(1) }, { slice: '@Bob', userId: mid(2) }] },
];
export const RESOLVE_SELF = SELF;

/** planMentions: text and members -> the typed text, the LineUia mentions, and the expected input box and message list texts. */
export const PLAN_CASES = [
  { text: '@amy 收到了嗎', chatType: 'group', candidates: [member(1, 'Amy')],
    expected: { mentions: [{ start: 0, end: 4, name: 'Amy' }], text: '@amy 收到了嗎', inputText: `${MARK} 收到了嗎`, messageText: '@Amy 收到了嗎' } },
  // The character before "@" is not a start or a space: a space is added (LINE offers members only at those two places).
  { text: '請看@bob,謝謝', chatType: 'group', candidates: [member(2, 'Bob')],
    expected: { mentions: [{ start: 3, end: 7, name: 'Bob' }], text: '請看 @bob,謝謝', inputText: `請看 ${MARK},謝謝`, messageText: '請看 @Bob,謝謝' } },
  { text: '請 @小明,@Bob 看', chatType: 'room', candidates: [member(1, ' 小明 '), member(2, 'Bob')],
    expected: { mentions: [{ start: 2, end: 5, name: '小明' }, { start: 7, end: 11, name: 'Bob' }], text: '請 @小明, @Bob 看',
      inputText: `請 ${MARK}, ${MARK} 看`, messageText: '請 @小明, @Bob 看' } },
  // A direct chat has no mentions.
  { text: '@Amy hi', chatType: 'direct', candidates: [member(1, 'Amy')], expected: { mentions: [], text: '@Amy hi', inputText: '@Amy hi', messageText: '@Amy hi' } },
  { text: '@Nobody hi', chatType: 'group', candidates: [member(1, 'Amy')], expected: { mentions: [], text: '@Nobody hi', inputText: '@Nobody hi', messageText: '@Nobody hi' } },
];
