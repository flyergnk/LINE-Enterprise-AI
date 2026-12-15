// F3 T5.2「找聊天室窗」元件（F3〈元件拆分〉、〈送出流程〉第 1、2 步、〈同名聊天室〉）。LineBridge 新寫。
// 聊天室名稱由參數傳入，直接呼叫 LineUia 的 find_chat；元件本身不查 DB。候選只有一個時才呼叫 open_chat（docs/todo/M5.md T5.2）。
// 呼叫者另外傳入 DB 的預期值（ChatContentExpectation，系統從讀取工具的查詢組出）時，同名聊天室用訊息內容確認（chat-content.ts）。
// 只依賴 uia-client 的介面（UiaClient），不碰 db、不做權限判斷（權限由 dispatcher 先問 F5，F4〈分工〉）。
//
// 候選判斷（T5.1 同名實測與審查的結論）：
// - LineUia find_chat 會列出清單中所有以名稱開頭的候選，`chatName` 是確定的聊天室名稱（= 名稱），名稱邊界不確定時為 null
//   （「N人」欄前還有欄位：可能是未命名群組的成員，也可能是預覽）。
// - null 的候選也可能是同名聊天室，所以和確定同名的一起算：超過一個 → 同名，沒有預期值就拒絕並列出全部候選。
// - 只有一個但名稱不確定 → 拒絕（不能確定就是這個聊天室）。
// - 開啟後無法用標題分辨兩個同名聊天室（T5.1 實測：兩個同名 1:1、兩個同名群組的標題都相同），所以同名一定在開啟前決定。
// - open_chat 回 uia_open_title_preexisting（開啟前已有標題相符的聊天室開著）：清單中只有這一個候選，相符的開著的聊天室就是它，
//   視為已開啟（alreadyOpen）。用訊息內容確認時，已開著的那一個一樣要通過開啟後的比對；不通過就是另一個同名聊天室開著
//   （chat_window_same_name_open）。
// - 用訊息內容確認：DB 有其他同名聊天室時，即使清單只列出一個候選也要比對（清單可能少列，例如從聊天列表刪除的聊天室）。
// 回傳的 candidates 不含清單項目原始 Name（含預覽，可能屬於 hidden 聊天室；F3〈同名聊天室〉第 4 項）。
import { decideByContent, messageSearchQuery, verifyMessages, type ChatContentExpectation, type ChatContentFormat } from './chat-content.js';
import { uiaCauseOf, type UiaClient, type UiaResponse } from '../uia-client.js';

/**
 * 找聊天室窗的錯誤代碼（ARCHITECTURE〈錯誤代碼〉）。下層（LineUia、uia-client）的代碼放在 `cause`。
 * - `chat_window_not_found`：清單沒有這個名稱的聊天室（cause：uia_chat_not_found）。
 * - `chat_window_ambiguous`：同名候選超過一個，而且沒有預期值（回傳 candidates）。
 * - `chat_window_name_uncertain`：只有一個候選，但名稱不確定等於參數（沒有預期值時回傳 candidates）。
 * - `chat_window_content_unverifiable`：要用訊息內容確認，但目標聊天室最新一則一般訊息不是純文字。
 * - `chat_window_content_mismatch`：預覽比對不是剛好一個候選相符，或相符的候選也符合其他同名聊天室。
 *   有預期值（呼叫者指定聊天室）時，所有錯誤都不回傳 candidates（F3〈同名聊天室〉第 2 項）。
 * - `chat_window_verify_failed`：開啟後訊息清單沒有任何一則和目標聊天室的訊息相符；聊天室已開啟，但不能當成目標聊天室（cause：read_messages 失敗時的代碼）。
 * - `chat_window_same_name_open`：要用訊息內容確認，open_chat 因已有標題相符的聊天室開著而沒有點開候選，而開著的那個比對失敗：
 *   它是另一個同名聊天室（cause：uia_open_title_preexisting）。使用者先在 LINE 切到別的聊天室再試。
 * - `chat_window_find_failed`：find_chat 失敗（cause：例如 uia_version_unsupported、uia_filter_switch_failed、uia_client_timeout）。
 * - `chat_window_open_failed`：open_chat 失敗（cause：例如 uia_candidate_changed、uia_open_title_mismatch、uia_chat_kind_mismatch）。
 * - `chat_window_bad_response`：LineUia 的成功回應缺少必要欄位。
 */
export const CHAT_WINDOW_ERROR_CODES = ['chat_window_not_found', 'chat_window_ambiguous', 'chat_window_name_uncertain',
  'chat_window_content_unverifiable', 'chat_window_content_mismatch', 'chat_window_verify_failed', 'chat_window_same_name_open',
  'chat_window_find_failed', 'chat_window_open_failed', 'chat_window_bad_response'] as const;
export type ChatWindowErrorCode = typeof CHAT_WINDOW_ERROR_CODES[number];

/** find_chat 的一個候選（回傳給呼叫者的欄位；不含清單項目原始 Name）。 */
export interface ChatWindowCandidate {
  index: number;
  chatName: string | null;
  exactName: boolean;
  isGroup: boolean;
  memberCount: number | null;
  unreadCount: number | null;
  dateLabel: string | null;
}

/** 解析後的候選，多了清單項目原始 Name（只在元件內部比對）。 */
export interface ParsedCandidate extends ChatWindowCandidate {
  itemName: string | null;
}

export type ChatWindowResult =
  | {
    ok: true;
    title: string;
    /** 聊天室開在主視窗（main）或個別視窗（separate）。 */
    window: 'main' | 'separate';
    /** 這次開啟（false）或開啟前就已經開著（true）。 */
    alreadyOpen: boolean;
    /** exact、group_suffix；已經開著時為 null。 */
    titleMatch: string | null;
    /** one_to_one、group、unknown；已經開著時為 null。 */
    chatKind: string | null;
    /** 是否用訊息內容確認過（F3〈同名聊天室〉）。 */
    contentVerified: boolean;
    lineVersion: string | null;
  }
  | {
    ok: false;
    code: ChatWindowErrorCode;
    cause?: string;
    candidates?: ChatWindowCandidate[];
    lineVersion?: string;
  };

export interface ChatWindowFinder {
  /**
   * `expectation` 有傳時，同名聊天室照 F3〈同名聊天室〉用訊息內容確認。
   * `searchFirst`：不讀目前篩選的清單，直接用聊天清單搜尋框找（delete_message 用；F3〈刪除訊息〉）。
   * `onRoute`：告訴呼叫者這次走哪一條路（記 log 用）。
   */
  find(title: string, signal: AbortSignal, expectation?: ChatContentExpectation,
    options?: { searchFirst?: boolean; backgroundOnly?: boolean; onRoute?: (route: ChatWindowRoute, detail?: ChatWindowRouteDetail) => void }): Promise<ChatWindowResult>;
}

/**
 * 找聊天室窗走的路：open（已開著，比對通過）、current（目前篩選的清單）、search（聊天清單搜尋框）、
 * all（切「全部」篩選）、message（用訊息搜尋開啟，同名聊天室）。
 */
export type ChatWindowRoute = 'open' | 'current' | 'search' | 'all' | 'message';
/** 搜尋試過但沒用上時，搜尋的結果代碼（`no_candidate` = 搜尋成功但沒有候選）。只記 log。 */
export interface ChatWindowRouteDetail { searchCode: string }

export interface ChatWindowConfig {
  /** open_chat 等標題出現的上限與輪詢間隔（毫秒；LineUia 的範圍 500～15000、50～2000）。 */
  openTimeoutMs: number;
  pollMs: number;
  /** 開啟後讀訊息清單最後幾項（LineUia read_messages 的 count，1～200）。 */
  verifyItemCount: number;
  /** LINE 介面的顯示格式（F3〈同名聊天室〉）。 */
  format: ChatContentFormat;
}

export type CandidateDecision =
  | { action: 'open'; index: number }
  | { action: 'reject'; code: Extract<ChatWindowErrorCode, 'chat_window_not_found' | 'chat_window_ambiguous' | 'chat_window_name_uncertain'> };

/** 純函式：find_chat 的候選 → 開哪一個或拒絕（見檔頭）。 */
export function decideCandidates(candidates: readonly ChatWindowCandidate[], title: string): CandidateDecision {
  if (candidates.length === 0) return { action: 'reject', code: 'chat_window_not_found' };
  const only = candidates[0];
  if (!only || candidates.length > 1) return { action: 'reject', code: 'chat_window_ambiguous' };
  if (only.chatName !== title) return { action: 'reject', code: 'chat_window_name_uncertain' };
  return { action: 'open', index: only.index };
}

function intOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** LineUia find_chat 的 candidates 欄位 → 候選；形狀不對回 null。 */
export function parseCandidates(value: unknown): ParsedCandidate[] | null {
  if (!Array.isArray(value)) return null;
  const out: ParsedCandidate[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') return null;
    const record = item as Record<string, unknown>;
    const index = intOrNull(record.index);
    if (index === null || index < 0 || typeof record.exactName !== 'boolean' || typeof record.isGroup !== 'boolean') return null;
    if (record.chatName !== null && typeof record.chatName !== 'string') return null;
    if (record.itemName !== undefined && typeof record.itemName !== 'string') return null;
    out.push({
      index,
      chatName: stringOrNull(record.chatName),
      exactName: record.exactName,
      isGroup: record.isGroup,
      memberCount: intOrNull(record.memberCount),
      unreadCount: intOrNull(record.unreadCount),
      dateLabel: stringOrNull(record.dateLabel),
      itemName: stringOrNull(record.itemName),
    });
  }
  return out;
}

/** 回傳給呼叫者的候選：去掉清單項目原始 Name。 */
export function publicCandidates(candidates: readonly ParsedCandidate[]): ChatWindowCandidate[] {
  return candidates.map((c) => ({ index: c.index, chatName: c.chatName, exactName: c.exactName, isGroup: c.isGroup,
    memberCount: c.memberCount, unreadCount: c.unreadCount, dateLabel: c.dateLabel }));
}

function versionOf(response: UiaResponse): string | undefined {
  return typeof response.version === 'string' ? response.version : undefined;
}

function failed(code: ChatWindowErrorCode, response: UiaResponse | null, extra: { candidates?: ChatWindowCandidate[] } = {}): ChatWindowResult {
  const cause = response && response.ok === false ? uiaCauseOf(response) : undefined;
  const lineVersion = response ? versionOf(response) : undefined;
  return { ok: false, code, ...(cause ? { cause } : {}), ...extra, ...(lineVersion ? { lineVersion } : {}) };
}

/** 要開的候選；`itemName` 有值時 open_chat 只在那一列的 Name 和它完全相同時才 Invoke（綁定用內容確認過的那一列）。 */
type ChooseResult = { index: number; itemName?: string } | { result: ChatWindowResult };

function choose(candidates: ParsedCandidate[], title: string, found: UiaResponse, expectation: ChatContentExpectation | undefined,
  format: ChatContentFormat): ChooseResult {
  // 有指定聊天室（有預期值）時，錯誤一律不回傳候選清單：其他同名或名稱相近的聊天室可能是 hidden，連日期也不透露（F3〈同名聊天室〉第 2 項）。
  const listed = expectation ? {} : { candidates: publicCandidates(candidates) };
  if (candidates.length === 0) return { result: failed('chat_window_not_found', found) };
  if (!expectation || (candidates.length === 1 && expectation.others.length === 0)) {
    const decision = decideCandidates(candidates, title);
    return decision.action === 'open' ? { index: decision.index } : { result: failed(decision.code, found, listed) };
  }
  if (candidates.some((candidate) => candidate.itemName === null)) return { result: failed('chat_window_bad_response', found) };
  const decision = decideByContent(candidates.map((c) => ({ index: c.index, itemName: c.itemName ?? '', isGroup: c.isGroup })), title,
    expectation, format);
  if (decision.action === 'reject') return { result: failed(decision.code, found) };
  const chosen = candidates.find((candidate) => candidate.index === decision.index);
  if (!chosen || chosen.chatName !== title || chosen.itemName === null) return { result: failed('chat_window_name_uncertain', found) };
  return { index: decision.index, itemName: chosen.itemName };
}

const MESSAGE_FALLBACK_CODES: ReadonlySet<ChatWindowErrorCode> = new Set(['chat_window_content_unverifiable', 'chat_window_content_mismatch']);

/** open_chat_by_message 在點開任何列之前就失敗的代碼：退回原本的錯誤。 */
const MESSAGE_NOT_CLICKED: ReadonlySet<string> = new Set(['uia_search_unsupported', 'uia_search_box_not_found', 'uia_search_busy',
  'uia_search_type_failed', 'uia_search_no_result', 'uia_search_incomplete', 'uia_search_ambiguous', 'uia_chat_not_found',
  'uia_open_title_preexisting', 'uia_open_title_unknown', 'uia_candidate_changed', 'uia_candidate_name_mismatch', 'uia_search_click_failed']);

/**
 * 0.1.44：用目標聊天室獨有的一句訊息搜尋開啟（LineUia open_chat_by_message），開啟後一樣比對訊息清單（verifyMessages）。
 * 沒有可用的訊息、或沒有點開任何列 → null（呼叫者回原本的錯誤）。
 */
async function openByMessage(client: UiaClient, config: ChatWindowConfig, title: string, expectation: ChatContentExpectation,
  kind: { chatType?: string }, signal: AbortSignal): Promise<ChatWindowResult | null> {
  const query = messageSearchQuery(expectation);
  if (query === null) return null;
  const opened = await client.request('open_chat_by_message', { title, query, timeoutMs: config.openTimeoutMs, pollMs: config.pollMs, ...kind }, signal);
  if (!opened.ok) return MESSAGE_NOT_CLICKED.has(opened.code) ? null : failed('chat_window_open_failed', opened);
  if ((opened.window !== 'main' && opened.window !== 'separate') || typeof opened.titleMatch !== 'string' || typeof opened.chatKind !== 'string') {
    return failed('chat_window_bad_response', opened);
  }
  const read = await client.request('read_messages', { title, count: config.verifyItemCount, ...kind }, signal);
  if (!read.ok) return failed('chat_window_verify_failed', read);
  const names = Array.isArray(read.names) && read.names.every((name) => typeof name === 'string') ? read.names as string[] : null;
  if (!names) return failed('chat_window_bad_response', read);
  if (!verifyMessages(names, expectation, config.format)) return failed('chat_window_verify_failed', read);
  return { ok: true, title, window: opened.window, alreadyOpen: false, titleMatch: opened.titleMatch, chatKind: opened.chatKind,
    contentVerified: true, lineVersion: versionOf(opened) ?? null };
}

/** 0.1.21：可以不切篩選的條件：有指定聊天室（預期值），而且 DB 沒有其他同名聊天室。 */
export function currentFilterEligible(expectation: ChatContentExpectation | undefined): boolean {
  return expectation !== undefined && expectation.others.length === 0;
}

export function createChatWindowFinder(client: UiaClient, config: ChatWindowConfig): ChatWindowFinder {
  return {
    async find(title, signal, expectation, options) {
      // T9.2：有目標的 chatType 時傳給 LineUia，清單 Name 依白名單的聊天室種類解析（F3〈元件拆分〉）。
      const kind = expectation?.chatType !== undefined ? { chatType: expectation.chatType } : {};
      // 不切前景的捷徑（0.1.12，2026-12-09 測試電腦實測：find_chat 切「全部」篩選要 SetFocus，會把 LINE 主視窗拉到前景）：
      // 有預期值時，先唯讀讀已開聊天室的訊息清單（read_messages 只讀 UIA，不碰焦點）。標題相符的聊天室已經開著，
      // 而且通過開啟後同一套內容比對（verifyMessages：有目標獨有的訊息 Name），就是目標聊天室，不必再看清單。
      // 沒開、比對不通過、讀取失敗，都走原本的 find_chat／open_chat。
      if (expectation) {
        const read = await client.request('read_messages', { title, count: config.verifyItemCount, ...kind }, signal);
        const names = read.ok && Array.isArray(read.names) && read.names.every((name) => typeof name === 'string') ? read.names as string[] : null;
        if (read.ok && names && (read.window === 'main' || read.window === 'separate') && verifyMessages(names, expectation, config.format)) {
          // contentVerified 的意義是「同名聊天室要靠內容分辨」（呼叫者據此只送一則，send_same_name_single_item）。
          // 捷徑一律比對內容，但只有 DB 有其他同名聊天室時才算同名（0.1.12 誤設成 true，每批只送得出一則；測試電腦實測）。
          options?.onRoute?.('open');
          return { ok: true, title, window: read.window, alreadyOpen: true, titleMatch: null, chatKind: null,
            contentVerified: expectation.others.length > 0, lineVersion: versionOf(read) ?? null };
        }
      }
      // 0.1.21 不切前景（開發電腦實測 2026-12-09）：切「全部」篩選要 SetFocus，會把 LINE 拉到前景。DB 沒有其他同名聊天室時，
      // 先用目前的篩選找（currentFilter）；清單剛好一個候選才用，open_chat 也沿用目前篩選，那一列在可見範圍內就背景點擊開啟。
      // 找不到或不只一個候選（篩選藏了目標、清單有同名），改走原本切「全部」的流程。DB 有同名時一律走原本流程（同名要完整候選）。
      // searchFirst 時跳過這一步，直接用搜尋框（搜尋結果的名稱完整，不受清單捲動與預覽影響）。
      const quick = currentFilterEligible(expectation) && options?.searchFirst !== true
        ? await client.request('find_chat', { title, pollMs: config.pollMs, currentFilter: true, ...kind }, signal) : null;
      const quickCandidates = quick?.ok ? parseCandidates(quick.candidates) : null;
      const currentFilter = quick !== null && quickCandidates !== null && quickCandidates.length === 1;
      // 0.1.40：目前篩選不能決定時，用聊天清單搜尋框找（背景打字，不切前景；同名聊天室全部列出）。搜尋失敗或沒有結果才切「全部」篩選。
      const searched = currentFilter ? null : await client.request('find_chat', { title, pollMs: config.pollMs, search: true, ...kind }, signal);
      const searchedCandidates = searched?.ok ? parseCandidates(searched.candidates) : null;
      const useSearch = searched !== null && searchedCandidates !== null && searchedCandidates.length > 0;
      let found: UiaResponse;
      if (currentFilter && quick) found = quick;
      else if (useSearch) found = searched;
      else found = options?.backgroundOnly ? searched ?? { ok: false, code: 'uia_background_unavailable' }
        : await client.request('find_chat', { title, pollMs: config.pollMs, ...kind }, signal);
      const filterOption = currentFilter ? { currentFilter: true } : useSearch ? { search: true } : {};
      options?.onRoute?.(currentFilter ? 'current' : useSearch ? 'search' : 'all',
        searched !== null && !useSearch ? { searchCode: searched.ok ? 'no_candidate' : searched.code } : undefined);
      if (!found.ok) return failed(found.code === 'uia_chat_not_found' ? 'chat_window_not_found' : 'chat_window_find_failed', found);
      const candidates = parseCandidates(found.candidates);
      if (!candidates) return failed('chat_window_bad_response', found);
      const chosen = choose(candidates, title, found, expectation, config.format);
      if ('result' in chosen) {
        // 0.1.44：同名聊天室用預覽分不出來時，改用目標獨有的一句訊息搜尋開啟（F3〈同名聊天室〉）。沒點開任何列就回原本的錯誤。
        const byMessage = expectation && !chosen.result.ok && MESSAGE_FALLBACK_CODES.has(chosen.result.code)
          ? await openByMessage(client, config, title, expectation, kind, signal) : null;
        if (byMessage) options?.onRoute?.('message');
        return byMessage ?? chosen.result;
      }
      const contentVerified = expectation !== undefined && !(candidates.length === 1 && expectation.others.length === 0);

      const opened = await client.request('open_chat', { title, index: chosen.index, ...(chosen.itemName !== undefined ? { itemName: chosen.itemName } : {}),
        timeoutMs: config.openTimeoutMs, pollMs: config.pollMs, ...filterOption, ...kind,
        ...(options?.backgroundOnly ? { backgroundOnly: true } : {}) }, signal);
      // 已載入但位於可視範圍外的列，背景點擊可能不可用；搜尋退路的舊預覽也可能已更新。
      // open_chat 在此代碼下尚未 Invoke，重新搜尋完整候選並核對後再開，仍維持背景操作。
      if (!opened.ok && opened.code === 'uia_background_unavailable' && currentFilter && options?.backgroundOnly) {
        return createChatWindowFinder(client, config).find(title, signal, expectation, { ...options, searchFirst: true });
      }
      const lineVersion = versionOf(opened) ?? versionOf(found) ?? null;
      let result: ChatWindowResult;
      if (!opened.ok) {
        if (opened.code !== 'uia_open_title_preexisting' || (opened.window !== 'main' && opened.window !== 'separate')) {
          return failed('chat_window_open_failed', opened);
        }
        result = { ok: true, title, window: opened.window, alreadyOpen: true, titleMatch: null, chatKind: null, contentVerified, lineVersion };
      } else {
        if ((opened.window !== 'main' && opened.window !== 'separate') || typeof opened.titleMatch !== 'string' || typeof opened.chatKind !== 'string') {
          return failed('chat_window_bad_response', opened);
        }
        result = { ok: true, title, window: opened.window, alreadyOpen: false, titleMatch: opened.titleMatch, chatKind: opened.chatKind, contentVerified, lineVersion };
      }
      if (!contentVerified || !expectation) return result;

      // 開啟後的比對（F3〈同名聊天室〉第 3 項）。
      const read = await client.request('read_messages', { title, count: config.verifyItemCount, ...kind }, signal);
      if (!read.ok) return failed('chat_window_verify_failed', read);
      const names = Array.isArray(read.names) && read.names.every((name) => typeof name === 'string') ? read.names as string[] : null;
      if (!names) return failed('chat_window_bad_response', read);
      if (!verifyMessages(names, expectation, config.format)) {
        // 沒有點開候選（已有同名的開著），開著的又不是目標：是另一個同名聊天室（F3〈同名聊天室〉第 3 項）。
        return result.alreadyOpen ? failed('chat_window_same_name_open', opened) : failed('chat_window_verify_failed', read);
      }
      return result;
    },
  };
}
