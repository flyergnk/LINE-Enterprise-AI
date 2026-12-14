import type { MentionRange } from './line.js';
import type { MessageContent } from './line.js';

/**
 * Message-text storage contract shared by every writer of `messages.text_content`
 * (the live LINE path and the official-database native path), so readers never
 * branch on the source:
 *
 * - Writers store the original text, `raw`, `content` and attachment names. They
 *   replace nothing: the user sees their own messages in full.
 * - Secret substrings are replaced only in an output for the Agent (MCP, Agent
 *   prompts, schedule summaries, forwards, memory, `/log`), in place and never the
 *   whole message, with `redactForAgent` (or `redactSensitiveText` when mention
 *   ranges must follow): `LW-XXXXXXXX` friend-invitation codes ->
 *   `[REDACTED_VERIFICATION_CODE]`, `RA-...` room-activation tokens -> `[REDACTED]`.
 *   Mention ranges are recomputed against the redacted text; a range that overlaps
 *   a replaced span is dropped.
 * - Only `text` messages carry a text body. Image, video, audio, file, sticker and
 *   contact messages store `text_content = NULL`; their payload lives in the
 *   attachment, sticker or contact descriptors.
 */
export const VERIFICATION_CODE_MARKER = '[REDACTED_VERIFICATION_CODE]';
export const ROOM_TOKEN_MARKER = '[REDACTED]';

const VERIFICATION_CODE = /LW-[A-HJ-NP-Z2-9]{8}/g;
const ROOM_TOKEN = /RA-[A-Za-z0-9_-]+/g;

const NON_TEXT_KINDS: ReadonlySet<string> = new Set(['image', 'video', 'audio', 'file', 'sticker', 'contact']);

export type RedactedText = Readonly<{ text: string; mentionRanges: MentionRange[]; redacted: boolean }>;

function replaceMatches(text: string, ranges: readonly MentionRange[], pattern: RegExp, marker: string): RedactedText {
  const spans = [...text.matchAll(pattern)].map((match) => ({ start: match.index!, end: match.index! + match[0].length }));
  if (spans.length === 0) return { text, mentionRanges: [...ranges], redacted: false };
  let result = '';
  let cursor = 0;
  for (const span of spans) {
    result += text.slice(cursor, span.start) + marker;
    cursor = span.end;
  }
  result += text.slice(cursor);
  const delta = marker.length;
  const shift = (offset: number): number => {
    let shifted = offset;
    for (const span of spans) if (span.end <= offset) shifted += delta - (span.end - span.start);
    return shifted;
  };
  const mentionRanges = ranges.flatMap((range): MentionRange[] => {
    if (spans.some((span) => span.start < range.end && span.end > range.start)) return [];
    return [{ ...range, start: shift(range.start), end: shift(range.end) }];
  });
  return { text: result, mentionRanges, redacted: true };
}

/** Friend-invitation verification codes only (the live path reads the raw text first to detect them). */
export function redactVerificationCodes(text: string, ranges: readonly MentionRange[] = []): RedactedText {
  return replaceMatches(text, ranges, VERIFICATION_CODE, VERIFICATION_CODE_MARKER);
}

/** Room-activation tokens only. */
export function redactRoomTokens(text: string, ranges: readonly MentionRange[] = []): RedactedText {
  return replaceMatches(text, ranges, ROOM_TOKEN, ROOM_TOKEN_MARKER);
}

/** Both secret classes, room tokens first (the order the live path applies them). */
export function redactSensitiveText(text: string, ranges: readonly MentionRange[] = []): RedactedText {
  const tokens = redactRoomTokens(text, ranges);
  const codes = redactVerificationCodes(tokens.text, tokens.mentionRanges);
  return { text: codes.text, mentionRanges: codes.mentionRanges, redacted: tokens.redacted || codes.redacted };
}

/** Free-form strings (attachment names, raw metadata values) with the same secret rules and no ranges. */
export function redactSensitiveString(value: string): string {
  return redactSensitiveText(value).text;
}

/**
 * The shared STORAGE-side cut of user text (message text, names, titles) that can later reach the Agent. The cut is at `max` UTF-16 units,
 * but when a verification code or room token crosses the cut point, the cut moves before the start of that match: a partial code is never stored.
 * (An output-side cut redacts first, then cuts.)
 */
export function cutKeepingSecretsWhole(text: string, max: number): string {
  if (text.length <= max) return text;
  let cut = max;
  for (const pattern of [VERIFICATION_CODE, ROOM_TOKEN]) {
    for (const match of text.matchAll(new RegExp(pattern.source, 'g'))) {
      const start = match.index ?? 0;
      if (start >= max) break;
      if (start + match[0].length > max) cut = Math.min(cut, start);
    }
  }
  const last = cut > 0 ? text.charCodeAt(cut - 1) : 0;
  // Never end on a lone high surrogate.
  if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
  return text.slice(0, cut);
}

/**
 * The detection of the central inbound gate: true when any value (text, attachment names, mime types, raw or native payloads, nested
 * objects) holds a verification code or a room token. A message that holds one starts no job, task or fixed reply.
 */
export function holdsSecret(...values: readonly unknown[]): boolean {
  let serialized: string;
  try { serialized = JSON.stringify(values); } catch { return false; }
  return serialized !== undefined && redactSensitiveText(serialized).redacted;
}

/** The one function that every output for the Agent applies to stored message text, attachment names and content strings. */
export function redactForAgent(value: string): string;
export function redactForAgent(value: string | null): string | null;
export function redactForAgent(value: string | null | undefined): string | null;
export function redactForAgent(value: string | null | undefined): string | null {
  return value === null || value === undefined ? null : redactSensitiveText(value).text;
}

/** The strings of a stored `MessageContent` that an Agent output shows, with the secret rules applied. */
export function redactMessageContent(content: MessageContent): MessageContent {
  switch (content.type) {
    case 'unsent': return content;
    case 'contact': return { ...content, displayName: content.displayName === null ? null : redactSensitiveString(content.displayName) };
    case 'location': return { ...content,
      title: content.title === null ? null : redactSensitiveString(content.title),
      address: content.address === null ? null : redactSensitiveString(content.address) };
    case 'rich': return { ...content, altText: content.altText === null ? null : redactSensitiveString(content.altText) };
    case 'event': return { ...content, text: content.text === null ? null : redactSensitiveString(content.text) };
    case 'unsupported': return { ...content, fallbackText: content.fallbackText === null ? null : redactSensitiveString(content.fallbackText) };
    case 'media': return content;
  }
}

/** The `text_content` representation per message kind (see the contract above). */
export function storedTextForKind(kind: string, text: string | null): string | null {
  return NON_TEXT_KINDS.has(kind) ? null : text;
}
