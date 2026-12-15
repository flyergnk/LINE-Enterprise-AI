// F3〈同名聊天室〉：用訊息內容確認同名聊天室中要開哪一個（T5.2 補強，2026-12-08 使用者決定）。LineBridge 新寫。
// 純函式：輸入是 LineUia 讀到的 Name（聊天清單項目、訊息清單項目）和系統從 DB 取得的預期值，輸出是開哪一個或拒絕的代碼。
// 不碰 UIA、不碰 DB（uia 不 import db：預期值的型別定義在這裡，由 src/main/index.ts 從讀取工具的查詢組出來）。
// 實測依據：X:\0000_ArchApp\LineBridge-S\t5.2\research-uia-text-accuracy.md
// - 聊天清單項目：「名稱[, 未讀數][, N人][, 預覽, 日期]」，預覽是最新一則一般訊息（系統訊息不更新），沒有「您：」前綴；
//   今天的訊息日期欄也是「YYYY年M月D日」（其他日期格式沒有實測 → 不認得就不比對）。
// - 訊息清單項目：對方「寄件者, 內容, 上午 H:MM」，自己「內容, 上午 H:MM, 已讀」或未讀時「內容, 上午 H:MM」。
// - 預覽與訊息內容可能含分隔字串，所以只從兩端剝，不用 split 取內容；剝法不確定時列出每一種可能。
// 這裡處理的文字只用來比對，不回傳給 agent、不寫 log（F3〈同名聊天室〉第 4 項）。

/** LINE 介面的顯示格式（LINE 版本相關的固定文字，由 src/main/index.ts 的設定傳入）。 */
export interface ChatContentFormat {
  separator: string;
  /** 未讀數欄，例如 /^\d+$/。 */
  unreadCount: RegExp;
  /** 群組人數欄，例如 /^\d+人$/。 */
  memberCount: RegExp;
  /** 日期欄，三個群組依序是年、月、日，例如 /^(\d{4})年(\d{1,2})月(\d{1,2})日$/。 */
  dateLabel: RegExp;
  am: string;
  pm: string;
  /** 自己的訊息被讀後的結尾欄，例如「已讀」。 */
  read: string;
  /**
   * 別人回覆訊息的 Name 開頭（時間欄之前），佔位字 {sender}、{quotedSender}、{quotedText}、{text}。
   * 沒有設定時不組回覆訊息的 Name。
   */
  reply?: string;
}

/** 別人回覆某則文字訊息的訊息（delete_message 組預期 Name 用）。 */
export interface ExpectedReply {
  senderName: string;
  quotedSenderName: string;
  quotedText: string;
  text: string;
  occurredAt: string;
}

/** DB 一則訊息（delete_message 組目標與相鄰訊息的預期 Name 用）。reply 是回覆對象；不是回覆為 null。 */
export interface ListedMessage {
  own: boolean;
  senderName: string | null;
  kind: string;
  text: string | null;
  recalled: boolean;
  occurredAt: string;
  reply: { senderName: string | null; text: string | null; kind: string } | null;
}

/**
 * 純函式：一則 DB 訊息在訊息清單的預期 Name。只組沒收回的文字訊息；回覆訊息只組別人回覆文字訊息的。
 * 組不出來回空陣列。
 */
export function listedMessageNames(message: ListedMessage, format: ChatContentFormat): string[] {
  if (message.kind !== 'text' || message.recalled || !message.text) return [];
  if (!message.reply) return expectedMessageNames({ own: message.own, senderName: message.senderName, text: message.text,
    occurredAt: message.occurredAt }, format);
  const quoted = message.reply;
  if (message.own || !message.senderName || quoted.kind !== 'text' || !quoted.senderName || !quoted.text) return [];
  return expectedReplyNames({ senderName: message.senderName, quotedSenderName: quoted.senderName, quotedText: quoted.text,
    text: message.text, occurredAt: message.occurredAt }, format);
}

/**
 * 純函式：目標上下相鄰訊息的預期 Name。messages 是新到舊，index 是目標。往兩側跳過已收回的訊息（全員刪除後清單上不顯示），
 * 取最近的一則；沒有這則、或組不出 Name（圖片、系統訊息等）時那一側是 null（不比對）。
 * prev 是較舊（清單上方）的，next 是較新（清單下方）的。
 */
export function deleteNeighborNames(messages: readonly ListedMessage[], index: number, format: ChatContentFormat):
  { prev: string[] | null; next: string[] | null } {
  const pick = (step: 1 | -1): string[] | null => {
    for (let i = index + step; i >= 0 && i < messages.length; i += step) {
      const message = messages[i];
      if (!message || message.recalled) continue;
      const names = listedMessageNames(message, format);
      return names.length > 0 ? names : null;
    }
    return null;
  };
  return { prev: pick(1), next: pick(-1) };
}

/** 純函式：別人回覆訊息在訊息清單的 Name。格式沒有 reply 時回空陣列。 */
export function expectedReplyNames(message: ExpectedReply, format: ChatContentFormat): string[] {
  if (!format.reply) return [];
  const fields: Record<string, string> = { sender: message.senderName, quotedSender: message.quotedSenderName,
    quotedText: message.quotedText, text: message.text };
  const body = format.reply.replace(/\{(sender|quotedSender|quotedText|text)\}/g, (_, key: string) => fields[key] ?? '');
  return [`${body}${format.separator}${formatTimeLabel(message.occurredAt, format)}`];
}

/** 一個聊天室的預覽預期值：沒有訊息、最新一則一般訊息是純文字、或不能比對。 */
export type PreviewExpectation =
  | { kind: 'none' }
  | { kind: 'text'; text: string; occurredAt: string }
  | { kind: 'unknown' };

/** 目標聊天室最新的一則純文字訊息（開啟後比對用）。 */
export interface ExpectedMessage {
  own: boolean;
  senderName: string | null;
  text: string;
  occurredAt: string;
}

/** 另一個同名聊天室的預期值。 */
export interface SameNameChat {
  /** LINE 清單上的群組標記（LineUia 的 isGroup）；聊天室類型無法對應時為 null，不用來排除。 */
  isGroup: boolean | null;
  preview: PreviewExpectation;
  /** 這個聊天室最新的純文字訊息（新到舊）：開啟後比對時，和它們相同的 Name 不能當成目標的證據。 */
  recent: readonly ExpectedMessage[];
  /** `recent` 已取到要求的則數，或這個聊天室的純文字訊息已經全部取完；false 時開啟後比對一律不通過。 */
  recentComplete: boolean;
}

/** 系統從 DB 取得的預期值（F3〈同名聊天室〉第 1 項）。 */
export interface ChatContentExpectation {
  /** T9.2：目標聊天室的 DB chatType。找聊天室窗把它傳給 LineUia find_chat／open_chat，依白名單的種類設定解析清單 Name。 */
  chatType?: string;
  target: PreviewExpectation;
  /** 目標聊天室在 LINE 清單上的群組標記；null 表示不確定，不用來排除候選。 */
  targetIsGroup: boolean | null;
  /** 其他同名聊天室（DB 中名稱完全相同、不是目標的聊天室）。 */
  others: readonly SameNameChat[];
  /** 目標聊天室最新的幾則純文字訊息，新到舊。 */
  recent: readonly ExpectedMessage[];
}

/** DB 的一則訊息（讀取工具查詢結果的子集，新到舊）→ 預覽預期值與開啟後比對用的訊息。 */
export interface StoredMessage {
  direction: 'inbound' | 'outbound';
  senderName: string | null;
  kind: string;
  text: string | null;
  recalled: boolean;
  occurredAt: string;
}

function isPlainText(message: StoredMessage): message is StoredMessage & { text: string } {
  return message.kind === 'text' && !message.recalled && typeof message.text === 'string' && message.text.length > 0;
}

/**
 * 預覽預期值：最新一則（呼叫者已排除系統訊息）是純文字 → text；沒有訊息 → none；其他 → unknown。
 * `messages` 是新到舊。
 */
export function previewExpectation(messages: readonly StoredMessage[]): PreviewExpectation {
  const latest = messages[0];
  if (!latest) return { kind: 'none' };
  return isPlainText(latest) ? { kind: 'text', text: latest.text, occurredAt: latest.occurredAt } : { kind: 'unknown' };
}

/** 開啟後比對用的訊息：新到舊的純文字訊息，最多 `limit` 則。 */
export function recentTextMessages(messages: readonly StoredMessage[], limit: number): ExpectedMessage[] {
  return messages.filter(isPlainText).slice(0, limit).map((message) => ({
    own: message.direction === 'outbound', senderName: message.senderName, text: message.text, occurredAt: message.occurredAt,
  }));
}

/**
 * 純文字訊息新到舊取 `count` 則：收回等不是純文字的不算，往前分頁補足（`readPage(after)` 回傳下一頁與各列的 keyset 位置）。
 * 讀到某頁不足 `pageSize` 列代表已取完（complete）；讀了 `maxPages` 頁仍不足就回 complete = false。
 */
export function collectPlainTexts<K>(readPage: (after: K | undefined) => ReadonlyArray<{ record: StoredMessage; key: K }>,
  count: number, pageSize: number, maxPages: number): { recent: ExpectedMessage[]; recentComplete: boolean } {
  const recent: ExpectedMessage[] = [];
  let after: K | undefined;
  for (let page = 0; page < maxPages; page += 1) {
    const rows = readPage(after);
    recent.push(...recentTextMessages(rows.map((row) => row.record), count - recent.length));
    if (recent.length >= count || rows.length < pageSize) return { recent, recentComplete: true };
    after = rows[rows.length - 1]?.key;
  }
  return { recent, recentComplete: false };
}

/** 本機時區的日期欄文字（YYYY年M月D日）。 */
export function formatDateLabel(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

/** 本機時區的時間欄文字（上午|下午 H:MM，12 小時制，小時不補零）。中午、午夜的寫法沒有實測，對不上時比對失敗。 */
export function formatTimeLabel(iso: string, format: ChatContentFormat): string {
  const date = new Date(iso);
  const hours = date.getHours();
  return `${hours < 12 ? format.am : format.pm} ${hours % 12 === 0 ? 12 : hours % 12}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** 清單項目剝出的預覽：none（沒有預覽欄）、每一種可能的預覽與日期欄；格式不認得時回 null。 */
export type ParsedPreview = { kind: 'none' } | { kind: 'preview'; dateLabel: string; previews: ReadonlySet<string> };

/**
 * 從清單項目原始 Name 剝出預覽：開頭剝「名稱, 」，結尾剝日期欄；中間開頭可能有未讀數欄、「N人」欄（有無與順序不確定），
 * 每一種剝法都算一個可能的預覽。日期欄格式不認得、或只剩一欄但不是「N人」時回 null。
 */
export function parsePreview(itemName: string, title: string, format: ChatContentFormat): ParsedPreview | null {
  if (itemName === title) return { kind: 'none' };
  const prefix = title + format.separator;
  if (!itemName.startsWith(prefix)) return null;
  const rest = itemName.slice(prefix.length);
  const cut = rest.lastIndexOf(format.separator);
  if (cut < 0) return format.memberCount.test(rest) ? { kind: 'none' } : null;
  const dateLabel = rest.slice(cut + format.separator.length);
  if (!format.dateLabel.test(dateLabel)) return null;
  const previews = new Set<string>();
  const pending = [rest.slice(0, cut)];
  for (let depth = 0; depth <= 2 && pending.length > 0; depth++) {
    const next: string[] = [];
    for (const value of pending) {
      previews.add(value);
      const at = value.indexOf(format.separator);
      if (at < 0) continue;
      const first = value.slice(0, at);
      if (format.unreadCount.test(first) || format.memberCount.test(first)) next.push(value.slice(at + format.separator.length));
    }
    pending.splice(0, pending.length, ...next);
  }
  return { kind: 'preview', dateLabel, previews };
}

function dateLabelEquals(label: string, iso: string, format: ChatContentFormat): boolean {
  const match = format.dateLabel.exec(label);
  if (!match) return false;
  return `${Number(match[1])}年${Number(match[2])}月${Number(match[3])}日` === formatDateLabel(iso);
}

export type ContentDecision =
  | { action: 'open'; index: number }
  | { action: 'reject'; code: 'chat_window_content_unverifiable' | 'chat_window_content_mismatch' };

/**
 * 開啟前的判斷（F3〈同名聊天室〉第 2 項）：
 * - 目標的預覽預期值不是純文字 → chat_window_content_unverifiable。
 * - 剛好一個候選的可能預覽包含目標文字、日期相同，而且其他同名聊天室的純文字預期值都不在它的可能預覽裡 → 開那一個。
 * - 其他 → chat_window_content_mismatch。
 */
export function decideByContent(candidates: ReadonlyArray<{ index: number; itemName: string; isGroup: boolean }>, title: string,
  expectation: ChatContentExpectation, format: ChatContentFormat): ContentDecision {
  const target = expectation.target;
  if (target.kind !== 'text') return { action: 'reject', code: 'chat_window_content_unverifiable' };
  // 個人和群組在清單上可以分辨（isGroup）：類型不同的候選與同名聊天室不會被誤認成目標，先排除（T5.2 實機驗證）。
  const sameKind = (isGroup: boolean | null): boolean =>
    expectation.targetIsGroup === null || isGroup === null || isGroup === expectation.targetIsGroup;
  const parsed = candidates.filter((candidate) => sameKind(candidate.isGroup))
    .map((candidate) => ({ index: candidate.index, preview: parsePreview(candidate.itemName, title, format) }));
  const matching = parsed.filter((item) => item.preview?.kind === 'preview'
    && item.preview.previews.has(target.text) && dateLabelEquals(item.preview.dateLabel, target.occurredAt, format));
  const only = matching[0];
  if (!only || matching.length > 1 || only.preview?.kind !== 'preview') return { action: 'reject', code: 'chat_window_content_mismatch' };
  const previews = only.preview.previews;
  if (expectation.others.some((other) => sameKind(other.isGroup) && other.preview.kind === 'text' && previews.has(other.preview.text))) {
    return { action: 'reject', code: 'chat_window_content_mismatch' };
  }
  return { action: 'open', index: only.index };
}

/** 搜尋字串的最少字數（code point）與最多長度（UTF-16；LINE 聊天清單搜尋框最多收 20 字，多的被截掉，0.1.44 測試電腦實測）。 */
export const MESSAGE_QUERY_MIN_CHARS = 4;
export const MESSAGE_QUERY_MAX_LENGTH = 20;

/** 前幾個 code point，總長度（UTF-16）不超過 max；不切開 surrogate pair。 */
function leadingChars(chars: readonly string[], max: number): string {
  let out = '';
  for (const char of chars) {
    if (out.length + char.length > max) break;
    out += char;
  }
  return out;
}

function searchText(text: string): string {
  return text.replace(/[\s\p{Cc}]+/gu, ' ').trim();
}

/**
 * 0.1.44：用訊息搜尋開同名聊天室的搜尋字串：目標最新的純文字訊息中，第一則（新到舊）空白正規化後至少 MESSAGE_QUERY_MIN_CHARS 字、
 * 取前 MESSAGE_QUERY_MAX_LENGTH 長度，而且不在任何其他同名聊天室的預覽或最新純文字訊息裡出現。沒有可用的回 null。
 */
export function messageSearchQuery(expectation: Pick<ChatContentExpectation, 'recent' | 'others'>): string | null {
  const otherTexts = expectation.others.flatMap((other) => [
    ...(other.preview.kind === 'text' ? [other.preview.text] : []), ...other.recent.map((message) => message.text),
  ]).map(searchText);
  for (const message of expectation.recent) {
    const chars = Array.from(searchText(message.text));
    if (chars.length < MESSAGE_QUERY_MIN_CHARS) continue;
    const query = leadingChars(chars, MESSAGE_QUERY_MAX_LENGTH).trim();
    if (!otherTexts.some((text) => text.includes(query))) return query;
  }
  return null;
}

/** 一則訊息在訊息清單上預期的完整 Name（F3〈同名聊天室〉第 3 項）。對方的訊息沒有寄件者名稱時無法組出，回空陣列。 */
/** 純函式：去掉結尾的「, 已讀」或「, 已讀 N」；沒有已讀欄時原樣回傳。 */
export function withoutReadLabel(name: string, format: ChatContentFormat): string {
  const suffix = `${format.separator}${format.read}`;
  const at = name.lastIndexOf(suffix);
  if (at < 0) return name;
  const rest = name.slice(at + suffix.length);
  return rest === '' || /^ \d+$/.test(rest) ? name.slice(0, at) : name;
}

export function expectedMessageNames(message: ExpectedMessage, format: ChatContentFormat): string[] {
  const sep = format.separator;
  const time = formatTimeLabel(message.occurredAt, format);
  if (message.own) return [`${message.text}${sep}${time}${sep}${format.read}`, `${message.text}${sep}${time}`];
  return message.senderName ? [`${message.senderName}${sep}${message.text}${sep}${time}`] : [];
}

/**
 * 開啟後的比對：目標聊天室至少一則純文字訊息的預期 Name 和訊息清單某一項完全相同，而且這個 Name 不是任何其他同名聊天室
 * 也會出現的 Name（兩邊都有同一分鐘的相同訊息時，不能用它分辨開著的是哪一個）。
 * 任何一個其他同名聊天室的訊息沒有取完整（recentComplete = false）時，無法排除，一律不通過。
 */
export function verifyMessages(names: readonly string[], expectation: Pick<ChatContentExpectation, 'recent' | 'others'>,
  format: ChatContentFormat): boolean {
  if (expectation.others.some((other) => !other.recentComplete)) return false;
  // 群組裡自己的訊息結尾是「已讀 N」（帶人數）：去掉已讀欄的 Name 也算出現（對上預期的「文字, 時間」）。
  const shown = new Set(names.flatMap((name) => [name, withoutReadLabel(name, format)]));
  const shared = new Set(expectation.others.flatMap((other) => other.recent.flatMap((message) => expectedMessageNames(message, format))));
  return expectation.recent.some((message) => expectedMessageNames(message, format).some((name) => shown.has(name) && !shared.has(name)));
}
