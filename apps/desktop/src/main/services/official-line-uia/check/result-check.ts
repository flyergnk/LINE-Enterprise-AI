// F3 T5.3「結果檢查」元件（F3〈元件拆分〉、〈送出流程〉第 4、5 步）。LineBridge 新寫。
// 呼叫 LineUia check_result：在時限內輪詢輸入框與訊息清單，回傳 sent、failed、unknown（判斷規則見 LineUia DecideSendResult）。
// - sent：輸入框清空，而且訊息清單最後一項變成自己傳的這段文字。
// - failed：時限內輸入框還是這段文字（Enter 沒有作用）；LineUia 在內容還是這段文字時清空輸入框（不讓遲到的 Enter 送出），
//   再觀察 settleMs，訊息清單沒有變化才算 failed。
// - unknown：其他情況。不重試（F4〈送出規則〉）。
// 只用 UIA 判斷，不回查 DB（docs/todo/M5.md T5.3）。只依賴 uia-client 的介面，不碰 db。
import { uiaCauseOf, type UiaClient } from '../uia-client.js';

/**
 * 結果檢查的錯誤代碼（ARCHITECTURE〈錯誤代碼〉）。下層（LineUia、uia-client）的代碼放在 `cause`。
 * 呼叫者要把這兩個代碼都當成結果 unknown（Enter 已經送過，無法確認）。
 * - `result_check_failed`：check_result 失敗（cause：例如 uia_main_window_not_found、uia_client_timeout）。
 * - `result_check_bad_response`：LineUia 的成功回應缺少必要欄位。
 */
export const RESULT_CHECK_ERROR_CODES = ['result_check_failed', 'result_check_bad_response'] as const;
export type ResultCheckErrorCode = typeof RESULT_CHECK_ERROR_CODES[number];

export const SEND_RESULTS = ['sent', 'failed', 'unknown'] as const;
export type SendResult = typeof SEND_RESULTS[number];

export interface ResultCheckConfig {
  /** 輪詢的上限與間隔（毫秒；LineUia 的範圍 500～30000、50～2000）。 */
  timeoutMs: number;
  pollMs: number;
  /** failed 前清空輸入框後，再觀察多久確認訊息清單沒有變化（毫秒；LineUia 的範圍 500～10000）。 */
  settleMs: number;
}

export type ResultCheckResult =
  | { ok: true; result: SendResult; /** failed 時 LineUia 是否清空了輸入框。 */ cleared: boolean; lineVersion: string | null }
  | { ok: false; code: ResultCheckErrorCode; cause?: string; lineVersion?: string };

export interface ResultChecker {
  /**
   * `before` 是送出動作回傳的送鍵前訊息清單。`text` 是訊息清單上預期的文字；`inputText` 是送鍵前輸入框的 Value
   * （F3〈標註〉：標註是 U+FFFC），沒有給時等於 text。
   */
  check(title: string, text: string, before: { count: number; last: string | null }, signal: AbortSignal, inputText?: string, chatType?: string):
    Promise<ResultCheckResult>;
  /**
   * T6.3：圖片、檔案的結果檢查（LineUia check_result media）。sent＝輸入框是空的、訊息清單剛好插入一項（可以插在尾端固定的
   * 送失敗項目前面，比對 `before.tail`），而且觀察滿 alertWatchMs 都沒有 LINE 提示視窗；出現提示視窗（超過上限、格式不支援）
   * 就關閉，回 failed（`alert`）；關不掉回 unknown（`alertOpen`）。
   * 圖片：時限到了草稿還在就清空，清單沒變才是 failed。其他都是 unknown。
   */
  checkMedia(title: string, media: 'image' | 'file', before: { count: number; tail: string[] }, signal: AbortSignal, chatType?: string):
    Promise<MediaResultCheckResult>;
}

export interface MediaResultCheckConfig {
  /** 輪詢上限（毫秒；LineUia 的範圍 500～30000，實際上限至少 alertWatchMs + 2 × pollMs）。 */
  timeoutMs: number;
  pollMs: number;
  settleMs: number;
  /** 要觀察多久沒有提示視窗才算 sent（毫秒；LineUia 的範圍 0～20000）。超過上限的檔案約 7–10 秒才跳提示（T6.2）。 */
  imageAlertWatchMs: number;
  fileAlertWatchMs: number;
}

export type MediaResultCheckResult =
  | { ok: true; result: SendResult; cleared: boolean; /** 看過 LINE 提示視窗。 */ alert: boolean;
    /** 提示視窗關不掉、還開著（結果是 unknown，要使用者處理）。 */ alertOpen: boolean; lineVersion: string | null }
  | { ok: false; code: ResultCheckErrorCode; cause?: string; lineVersion?: string };

function isSendResult(value: unknown): value is SendResult {
  return typeof value === 'string' && (SEND_RESULTS as readonly string[]).includes(value);
}

export function createResultChecker(client: UiaClient, config: ResultCheckConfig, media: MediaResultCheckConfig): ResultChecker {
  return {
    async checkMedia(title, kind, before, signal, chatType) {
      const response = await client.request('check_result', { title, media: kind, beforeCount: before.count, beforeTail: before.tail,
        timeoutMs: media.timeoutMs, pollMs: media.pollMs, settleMs: media.settleMs,
        alertWatchMs: kind === 'image' ? media.imageAlertWatchMs : media.fileAlertWatchMs, ...(chatType ? { chatType } : {}) }, signal);
      const lineVersion = typeof response.version === 'string' ? response.version : undefined;
      const version = lineVersion ? { lineVersion } : {};
      if (!response.ok) return { ok: false, code: 'result_check_failed', cause: uiaCauseOf(response), ...version };
      if (!isSendResult(response.result) || typeof response.cleared !== 'boolean' || typeof response.alert !== 'boolean'
        || typeof response.alertOpen !== 'boolean') {
        return { ok: false, code: 'result_check_bad_response', ...version };
      }
      return { ok: true, result: response.result, cleared: response.cleared, alert: response.alert, alertOpen: response.alertOpen,
        lineVersion: lineVersion ?? null };
    },
    async check(title, text, before, signal, inputText, chatType) {
      const response = await client.request('check_result', { title, text, beforeCount: before.count, beforeLast: before.last,
        timeoutMs: config.timeoutMs, pollMs: config.pollMs, settleMs: config.settleMs,
        ...(inputText !== undefined && inputText !== text ? { inputText } : {}), ...(chatType ? { chatType } : {}) }, signal);
      const lineVersion = typeof response.version === 'string' ? response.version : undefined;
      const version = lineVersion ? { lineVersion } : {};
      if (!response.ok) return { ok: false, code: 'result_check_failed', cause: uiaCauseOf(response), ...version };
      if (!isSendResult(response.result) || typeof response.cleared !== 'boolean') return { ok: false, code: 'result_check_bad_response', ...version };
      return { ok: true, result: response.result, cleared: response.cleared, lineVersion: lineVersion ?? null };
    },
  };
}
