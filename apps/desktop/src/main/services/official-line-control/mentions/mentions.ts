// Mention component: turns "@name" in an Agent text into mention ranges and into the plan that LineUia needs.
// Pure functions, no state, no database. Port of LineBridge src/main/mcp/tools/uia/agent-mentions.ts, which copies LINEJS
// resolveAgentMentions (apps/desktop/src/main/services/agent-mentions.ts). Same outputs for the same inputs.
// Differences from the LineBridge original: English comments only; no other change.

/** A chat member the Agent may mention. `name` is the display name shown in the chat history (contact nickname, contact name, member name). */
export interface MentionCandidate { mid: string; name: string }

export const OUTGOING_MENTIONS_MAX = 20;
/** One outgoing mention: UTF-16 code-unit offsets [start, end) of the `@name` text, and the mentioned member's MID. */
export interface OutgoingMention { start: number; end: number; userId: string }

/** A Talk user MID (u) for a Talk chat, a Square community member MID (p) for a community. */
const TALK_MID = /^u[0-9a-fA-F]{32}$/;
const COMMUNITY_MEMBER_MID = /^p[0-9a-fA-F]{32}$/;
export const mentionMidPattern = (chatType: string): RegExp => chatType === 'community' || chatType === 'thread' ? COMMUNITY_MEMBER_MID : TALK_MID;
const WORD_CHAR = /[A-Za-z0-9_]/;
const FENCE = /(^|\n)```[^\n]*\n[\s\S]*?\n```(?=\n|$)/g;

const normalizeName = (name: string): string => name.trim().toLowerCase();

/** [start, end) ranges of fenced code blocks, where `@` is code rather than a mention. */
function fencedRanges(text: string): Array<[number, number]> {
  return [...text.matchAll(FENCE)].map((match) => [match.index, match.index + match[0].length] as [number, number]);
}

/**
 * Converts `@name` in an Agent text into LINE mention ranges (UTF-16 offsets into `text`; the text itself is not changed).
 *
 * - Only members whose normalized (trimmed, case-insensitive) display name equals the text after `@` are mentioned; the longest
 *   name wins, so names with spaces or punctuation work and "Amy Lin" beats "Amy".
 * - Two different members with the same normalized name are ambiguous: that `@` is left as plain text (no shorter fallback).
 * - `selfMid` and anything that is not a user MID is never mentioned. At most OUTGOING_MENTIONS_MAX mentions are produced.
 * - An ASCII word character directly before `@` (an e-mail address) or directly after a name that ends in one (`@Amyx` for
 *   `Amy`) is not a mention. `@` inside fenced code blocks is ignored.
 */
export function resolveAgentMentions(text: string, candidates: readonly MentionCandidate[], selfMid: string | null = null,
  chatType = 'group'): OutgoingMention[] {
  if (!text.includes('@') || candidates.length === 0) return [];
  const USER_MID = mentionMidPattern(chatType);
  // The own name of the account takes part in the longest-match contest (as a name that is never mentioned), so "@Bot Helper"
  // is not turned into a mention of a member called "Bot" when the account is "Bot Helper".
  const members = new Map<string, { name: string; length: number; mids: Set<string>; self: boolean }>();
  for (const candidate of candidates) {
    const trimmed = candidate.name.trim();
    if (!trimmed || !USER_MID.test(candidate.mid)) continue;
    const key = normalizeName(trimmed);
    const entry = members.get(key) ?? { name: key, length: trimmed.length, mids: new Set<string>(), self: false };
    if (candidate.mid === selfMid) entry.self = true;
    else entry.mids.add(candidate.mid);
    members.set(key, entry);
  }
  const names = [...members.values()].sort((left, right) => right.length - left.length);
  const fences = fencedRanges(text);
  const result: OutgoingMention[] = [];
  for (let at = text.indexOf('@'); at >= 0 && result.length < OUTGOING_MENTIONS_MAX; at = text.indexOf('@', at + 1)) {
    if (fences.some(([start, end]) => at >= start && at < end)) continue;
    if (at > 0 && WORD_CHAR.test(text.charAt(at - 1))) continue;
    for (const entry of names) {
      const end = at + 1 + entry.length;
      if (end > text.length) continue;
      if (text.slice(at + 1, end).toLowerCase() !== entry.name) continue;
      if (WORD_CHAR.test(entry.name.charAt(entry.name.length - 1)) && end < text.length && WORD_CHAR.test(text.charAt(end))) continue;
      if (entry.mids.size === 1 && !entry.self) {
        for (const userId of entry.mids) result.push({ start: at, end, userId });
      }
      // Longest match decides: an ambiguous name is not retried with a shorter one.
      at = end - 1;
      break;
    }
  }
  return result;
}

/** The mention plan of one text item. */
export interface MentionPlan {
  /** The mentions for LineUia set_text: range inside `text` and the member name (trimmed). */
  mentions: { start: number; end: number; name: string }[];
  /** The text that is typed: a space is added before an "@name" that follows a non-space character (LINE offers members only at the start or after a space). The ranges of `mentions` refer to it. */
  text: string;
  /** The input box Value after the mentions are done: each "@name" is replaced by U+FFFC (same rule as LineUia MentionInputValue). */
  inputText: string;
  /** The text in the message list after the send: each "@name" is replaced by "@" and the member name (LINE stores the member name, not the case that the Agent wrote). */
  messageText: string;
}

/** Chat types that have mentions: group, room, community and thread (a direct chat has no member list). */
const MENTION_CHAT_TYPES: ReadonlySet<string> = new Set(['group', 'room', 'community', 'thread']);

/** Pure function: the result of resolveAgentMentions -> the mention plan. Without mentions `mentions` is empty and both expected texts equal `text`. */
export function planMentions(text: string, candidates: readonly MentionCandidate[], selfMid: string | null, chatType: string): MentionPlan {
  const resolved = MENTION_CHAT_TYPES.has(chatType) ? resolveAgentMentions(text, candidates, selfMid, chatType) : [];
  const names = new Map(candidates.map((candidate) => [candidate.mid, candidate.name.trim()]));
  const mentions: MentionPlan['mentions'] = [];
  let typed = '';
  let inputText = '';
  let messageText = '';
  let pos = 0;
  for (const mention of resolved) {
    let before = text.slice(pos, mention.start);
    const previous = mention.start > 0 ? text.charAt(mention.start - 1) : '';
    if (previous !== '' && !/\s/.test(previous)) before += ' ';
    typed += before;
    mentions.push({ start: typed.length, end: typed.length + (mention.end - mention.start), name: names.get(mention.userId) ?? '' });
    typed += text.slice(mention.start, mention.end);
    inputText += `${before}￼`;
    messageText += `${before}@${names.get(mention.userId) ?? ''}`;
    pos = mention.end;
  }
  const rest = text.slice(pos);
  return { mentions, text: typed + rest, inputText: inputText + rest, messageText: messageText + rest };
}
