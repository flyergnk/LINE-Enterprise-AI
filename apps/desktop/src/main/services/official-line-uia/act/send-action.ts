// F3 T5.3「文字輸入」與「送出動作」元件（F3〈元件拆分〉、〈送出流程〉第 3、4 步；ARCHITECTURE：send-action.ts）。LineBridge 新寫。
// - fillText：LineUia set_text。輸入框是空的才填字（0.1.11 起預設背景點擊＋WM_CHAR，不碰前景；退路 SetValue），等 Value 等於文字；
//   不相等就清空（不留下這次填的內容）。
// - pressEnter：LineUia send_enter。輸入框是這段文字、鍵盤焦點在輸入框，才用 PostMessage 把 Enter 送到該視窗的頂層 hwnd；
//   回傳送鍵前訊息清單的項目數與最後一項 Name，交給結果檢查比對。
// 兩個步驟各呼叫一次 LineUia，彼此不互相呼叫，由系統組合（F3〈元件拆分〉）。只依賴 uia-client 的介面，不碰 db。
// 送鍵前訊息清單的最後一項 Name 是聊天內容：只在系統內部傳給結果檢查，不回傳給 agent、不寫 log。
import { inputGateOf, uiaCauseOf, type InputGate, type UiaClient, type UiaResponse } from '../uia-client.js';

/**
 * 文字輸入與送出動作的錯誤代碼（ARCHITECTURE〈錯誤代碼〉）。下層（LineUia、uia-client）的代碼放在 `cause`。
 * - `send_action_draft_present`：fillText 時輸入框已有文字，沒有填入（cause：uia_state_draft_present）。
 * - `send_action_text_mismatch`：fillText 填入後輸入框不是這段文字；已嘗試清空（`cleared`）（cause：uia_text_mismatch、uia_text_set_failed）。
 * - `send_action_input_mismatch`：pressEnter 時輸入框不是這段文字，沒有送鍵（cause：uia_send_input_mismatch）。
 * - `send_action_focus_failed`：pressEnter 時鍵盤焦點移不到輸入框，沒有送鍵（cause：uia_send_focus_failed）。
 * - `send_action_mention_failed`：fillText 選不到標註（F3〈標註〉）；已嘗試清空（cause：uia_mention_unavailable、uia_mention_not_found、
 *   uia_mention_select_failed）。
 * - `send_action_failed`：其他失敗（cause：例如 uia_state_chat_not_found、uia_send_window_invalid、uia_client_timeout）。
 * - `send_action_bad_response`：LineUia 的成功回應缺少必要欄位。
 * pressEnter 失敗時另外回傳 `mayHaveSent`：LineUia 回了自己的失敗代碼（送鍵前就檢查失敗）為 false；呼叫 LineUia 逾時、被取消、
 * 回應格式不對、成功但欄位不對時，Enter 可能已經送出，為 true（呼叫者要當成結果不明，不可重試）。
 */
export const SEND_ACTION_ERROR_CODES = ['send_action_draft_present', 'send_action_text_mismatch', 'send_action_input_mismatch',
  'send_action_focus_failed', 'send_action_user_busy', 'send_action_mention_failed', 'send_action_failed', 'send_action_bad_response'] as const;
export type SendActionErrorCode = typeof SEND_ACTION_ERROR_CODES[number];

export interface SendActionConfig {
  /** set_text 等 Value 變成文字的上限與輪詢間隔（毫秒；LineUia 的範圍 200～5000、25～1000）。 */
  fillTimeoutMs: number;
  fillPollMs: number;
  /** 不打擾使用者：使用者閒置 idleMs 才填字，最多等 idleWaitMs（LineUia 範圍 0～60000）。 */
  idleMs: number;
  idleWaitMs: number;
}

/** restore_foreground 的結果（只有代碼，可以寫進 log）。 */
export interface RestoreForegroundResult {
  decision: string;
  restored: boolean;
  method: string | null;
}

/** 純函式：restore_foreground 的回應 → 結果；失敗或格式不對回 { decision: 失敗代碼 }。 */
export function restoreResultOf(response: UiaResponse): RestoreForegroundResult {
  if (!response.ok) return { decision: response.code, restored: false, method: null };
  const { decision, restored, method } = response;
  if (typeof decision !== 'string' || typeof restored !== 'boolean' || (method !== null && typeof method !== 'string')) {
    return { decision: 'restore_bad_response', restored: false, method: null };
  }
  return { decision, restored, method };
}

/** 送鍵前的訊息清單（結果檢查的比對基準）。 */
export interface MessageListSnapshot {
  count: number;
  /** 最後一項的 Name；清單是空的時為 null。 */
  last: string | null;
  /** T6.3：最後幾項（LineUia 最多 8 項）的 Name，由舊到新；圖片、檔案的結果檢查用。 */
  tail: string[];
}

/** 純函式：LineUia 回應的 beforeTail（字串陣列，長度必須是 min(count, 8)）；格式不對回 null。 */
export function tailOf(value: unknown, count: unknown): string[] | null {
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) return null;
  return Array.isArray(value) && value.length === Math.min(count, 8) && value.every((item) => typeof item === 'string') ? value as string[] : null;
}

export type FillTextResult =
  | { ok: true; window: 'main' | 'separate'; lineVersion: string | null; gate: InputGate | null;
    /** background：背景訊息打字（不碰前景）；foreground：退回 SetValue（會切前景）；舊版 LineUia 沒有這欄為 null。 */
    inputMode: 'background' | 'foreground' | null }
  | { ok: false; code: SendActionErrorCode; cause?: string; cleared?: boolean; lineVersion?: string };

export type PressEnterResult =
  | { ok: true; window: 'main' | 'separate'; before: MessageListSnapshot; lineVersion: string | null }
  | { ok: false; code: SendActionErrorCode; cause?: string; mayHaveSent: boolean; lineVersion?: string };

export interface SendAction {
  /** mentions：F3〈標註〉，有時 LineUia 把這些「@名稱」選成標註（只走背景）。 */
  fillText(title: string, text: string, signal: AbortSignal, mentions?: readonly TextMention[], chatType?: string): Promise<FillTextResult>;
  /** gate：fillText 回傳的基準；途中使用者有輸入就不送鍵（uia_user_input）。 */
  pressEnter(title: string, text: string, signal: AbortSignal, gate?: InputGate, chatType?: string): Promise<PressEnterResult>;
  /** T6.3：同 pressEnter，但輸入框要是圖片草稿（clipboard.ts 貼上的圖片；LineUia send_enter media:"image"）。 */
  pressImageEnter(title: string, signal: AbortSignal, gate?: InputGate, chatType?: string): Promise<PressEnterResult>;
  /** 開聊天室之前的前景視窗 hwnd（LineUia foreground）；讀不到回 null。 */
  captureForeground(signal: AbortSignal): Promise<number | null>;
  /** 結果確定後把前景還給開聊天室之前的視窗（LineUia restore_foreground）。失敗不影響送出結果。 */
  restoreForeground(prevForeground: number, signal: AbortSignal): Promise<RestoreForegroundResult>;
}

/** uia-client 自己的失敗中，LineUia 程序可能已經送出 Enter 的那些（程序已啟動，但沒有拿到它的回應）。 */
const UNCERTAIN_CLIENT_CODES: ReadonlySet<string> = new Set(['uia_client_timeout', 'uia_client_aborted', 'uia_client_bad_response']);

/** 純函式：pressEnter 失敗時，Enter 是否可能已經送出。 */
export function enterMayHaveSent(cause: string): boolean {
  return UNCERTAIN_CLIENT_CODES.has(cause);
}

/** 純函式：set_text 的失敗代碼 → 這個元件的代碼。 */
export function fillTextCode(cause: string): SendActionErrorCode {
  if (cause === 'uia_state_draft_present') return 'send_action_draft_present';
  if (cause === 'uia_text_mismatch' || cause === 'uia_text_set_failed') return 'send_action_text_mismatch';
  if (cause === 'uia_user_active' || cause === 'uia_user_input') return 'send_action_user_busy';
  if (cause.startsWith('uia_mention_')) return 'send_action_mention_failed';
  return 'send_action_failed';
}

/** F3〈標註〉：text 裡要選成 LINE 標註的「@名稱」（[start, end) 是 UTF-16 位置，name 是成員名稱）。 */
export interface TextMention {
  start: number;
  end: number;
  name: string;
}

/** 純函式：send_enter 的失敗代碼 → 這個元件的代碼。 */
export function pressEnterCode(cause: string): SendActionErrorCode {
  if (cause === 'uia_send_input_mismatch') return 'send_action_input_mismatch';
  if (cause === 'uia_send_focus_failed') return 'send_action_focus_failed';
  if (cause === 'uia_user_input') return 'send_action_user_busy';
  return 'send_action_failed';
}

function versionOf(response: UiaResponse): string | undefined {
  return typeof response.version === 'string' ? response.version : undefined;
}

function windowOf(response: UiaResponse): 'main' | 'separate' | null {
  return response.window === 'main' || response.window === 'separate' ? response.window : null;
}

export function createSendAction(client: UiaClient, config: SendActionConfig): SendAction {
  const enter = async (params: Record<string, unknown>, signal: AbortSignal): Promise<PressEnterResult> => {
    const response = await client.request('send_enter', params, signal);
    const lineVersion = versionOf(response);
    const version = lineVersion ? { lineVersion } : {};
    if (!response.ok) {
      return { ok: false, code: pressEnterCode(response.code), cause: uiaCauseOf(response), mayHaveSent: enterMayHaveSent(response.code), ...version };
    }
    const window = windowOf(response);
    const count = response.beforeCount;
    const last = response.beforeLast;
    const tail = tailOf(response.beforeTail, count);
    if (!window || typeof count !== 'number' || !Number.isInteger(count) || count < 0 || (last !== null && typeof last !== 'string') || !tail) {
      // LineUia 回了成功：Enter 已經送出，只是回應不完整。
      return { ok: false, code: 'send_action_bad_response', mayHaveSent: true, ...version };
    }
    return { ok: true, window, before: { count, last, tail }, lineVersion: lineVersion ?? null };
  };
  return {
    async fillText(title, text, signal, mentions, chatType) {
      const response = await client.request('set_text', { title, text, timeoutMs: config.fillTimeoutMs, pollMs: config.fillPollMs,
        idleMs: config.idleMs, idleWaitMs: config.idleWaitMs, ...(mentions && mentions.length > 0 ? { mentions } : {}),
        ...(chatType ? { chatType, backgroundOnly: true } : {}) }, signal);
      const lineVersion = versionOf(response);
      const version = lineVersion ? { lineVersion } : {};
      if (!response.ok) {
        const cleared = typeof response.cleared === 'boolean' ? { cleared: response.cleared } : {};
        return { ok: false, code: fillTextCode(response.code), cause: uiaCauseOf(response), ...cleared, ...version };
      }
      const window = windowOf(response);
      if (!window) return { ok: false, code: 'send_action_bad_response', ...version };
      const inputMode = response.mode === 'background' || response.mode === 'foreground' ? response.mode : null;
      return { ok: true, window, lineVersion: lineVersion ?? null, gate: inputGateOf(response), inputMode };
    },

    pressEnter: (title, text, signal, gate, chatType) => enter({ title, text, ...(gate ?? {}), ...(chatType ? { chatType } : {}) }, signal),
    pressImageEnter: (title, signal, gate, chatType) => enter({ title, media: 'image', ...(gate ?? {}), ...(chatType ? { chatType } : {}) }, signal),
    async captureForeground(signal) {
      const response = await client.request('foreground', {}, signal);
      const hwnd = response.ok ? response.hwnd : null;
      return typeof hwnd === 'number' && Number.isInteger(hwnd) && hwnd > 0 ? hwnd : null;
    },
    async restoreForeground(prevForeground, signal) {
      // 還原失敗（被前景鎖擋、使用者已切走）不影響送出結果，也不重試。
      return restoreResultOf(await client.request('restore_foreground', { prev: prevForeground }, signal));
    },
  };
}
