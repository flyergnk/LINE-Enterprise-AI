// F3 T6.3「送檔案」元件（F3〈送檔案〉方案 (b)、〈實測結果〉「LineUia 必須遵守」；ARCHITECTURE：file-dialog.ts）。LineBridge 新寫。
// 呼叫 LineUia send_file：輸入框是空的 → Invoke「傳送檔案」→ 等這個視窗擁有的選檔視窗（#32770）→ 只用 Win32 核對開啟／取消鈕與
// 檔名欄、寫入路徑並讀回 → 按「開啟」（LINE 立刻送出，沒有確認視窗，P5）。任何核對失敗都對選檔視窗送 WM_CLOSE，不按「開啟」。
// 回傳按下前的訊息清單，交給結果檢查（result-check.ts checkMedia）。只依賴 uia-client 的介面，不碰 db。檔案路徑不寫 log。
import { uiaCauseOf, type UiaClient, type UiaResponse } from '../uia-client.js';

/** uia-client 自己的失敗中，LineUia 程序可能已經按了「開啟」的那些（程序已啟動，但沒有拿到它的回應；同 send-action.ts）。 */
const UNCERTAIN_CLIENT_CODES: ReadonlySet<string> = new Set(['uia_client_timeout', 'uia_client_aborted', 'uia_client_bad_response']);

/**
 * 送檔案的錯誤代碼（ARCHITECTURE〈錯誤代碼〉）。下層（LineUia、uia-client）的代碼放在 `cause`。
 * - `file_dialog_draft_present`：輸入框已有文字（cause：uia_state_draft_present）。
 * - `file_dialog_button_not_found`：找不到剛好一個「傳送檔案」鈕（cause：uia_file_button_not_found）。
 * - `file_dialog_not_verified`：都沒有送出（cause：uia_file_dialog_*，stuck、close_failed 除外）。
 *   - Invoke 前已經有選檔視窗開著（preexisting）：不 Invoke，也不碰那個視窗，它留著。
 *   - Invoke 後選檔視窗沒有出現（not_found）。
 *   - 本次開啟的選檔視窗不只一個、標題、按鈕、檔名欄核對不符、切換資料夾失敗，或最後一次按「開啟」後跳出訊息框（open_failed）：
 *     選檔視窗與訊息框都已確認關閉。
 * - `file_dialog_left_open`：最後一次按「開啟」之前的核對失敗，但選檔視窗關不掉，留著要使用者處理；沒有送出
 *   （cause：uia_file_dialog_close_failed）。
 * - `file_dialog_stuck`：最後一次按「開啟」後選檔視窗沒有關閉，或跳出訊息框但關不掉（cause：uia_file_dialog_stuck）；可能已送出。
 * - `file_dialog_failed`：其他失敗（cause：例如 uia_file_unreadable、uia_alert_preexisting、uia_client_timeout）。
 * - `file_dialog_bad_response`：LineUia 的成功回應缺少必要欄位（已按「開啟」）。
 * 失敗時另外回傳 `mayHaveSent`：stuck、bad_response，以及呼叫 LineUia 逾時、被取消、回應格式不對時為 true
 * （呼叫者要當成結果不明，不可重試）；其他 LineUia 自己的失敗都確定沒有送出（open_failed 雖然已按「開啟」，
 * 但選檔視窗還開著並跳出訊息框，代表沒有選到檔案），為 false。
 */
export const FILE_DIALOG_ERROR_CODES = ['file_dialog_draft_present', 'file_dialog_button_not_found', 'file_dialog_not_verified',
  'file_dialog_left_open', 'file_dialog_stuck', 'file_dialog_failed', 'file_dialog_bad_response'] as const;
export type FileDialogErrorCode = typeof FILE_DIALOG_ERROR_CODES[number];

export interface FileDialogConfig {
  /** 等選檔視窗出現、關閉的上限與輪詢間隔（毫秒；LineUia 的範圍 1000～15000、25～1000）。 */
  dialogTimeoutMs: number;
  pollMs: number;
}

export type SendFileResult =
  | { ok: true; window: 'main' | 'separate'; before: { count: number; last: string | null; tail: string[] }; lineVersion: string | null }
  | { ok: false; code: FileDialogErrorCode; cause?: string; mayHaveSent: boolean; lineVersion?: string };

export interface FileDialogSender {
  sendFile(title: string, path: string, signal: AbortSignal, chatType?: string): Promise<SendFileResult>;
}

/** 純函式：send_file 的失敗代碼 → 這個元件的代碼。 */
export function sendFileCode(cause: string): FileDialogErrorCode {
  if (cause === 'uia_state_draft_present') return 'file_dialog_draft_present';
  if (cause === 'uia_file_button_not_found') return 'file_dialog_button_not_found';
  if (cause === 'uia_file_dialog_stuck') return 'file_dialog_stuck';
  if (cause === 'uia_file_dialog_close_failed') return 'file_dialog_left_open';
  if (cause.startsWith('uia_file_dialog_')) return 'file_dialog_not_verified';
  return 'file_dialog_failed';
}

/** 純函式：send_file 失敗時，檔案是否可能已經送出。 */
export function fileMayHaveSent(cause: string): boolean {
  return cause === 'uia_file_dialog_stuck' || UNCERTAIN_CLIENT_CODES.has(cause);
}

function versionOf(response: UiaResponse): string | undefined {
  return typeof response.version === 'string' ? response.version : undefined;
}

export function createFileDialogSender(client: UiaClient, config: FileDialogConfig): FileDialogSender {
  return {
    async sendFile(title, path, signal, chatType) {
      const response = await client.request('send_file', { title, path, dialogTimeoutMs: config.dialogTimeoutMs, pollMs: config.pollMs,
        ...(chatType ? { chatType } : {}) }, signal);
      const lineVersion = versionOf(response);
      const version = lineVersion ? { lineVersion } : {};
      if (!response.ok) {
        return { ok: false, code: sendFileCode(response.code), cause: uiaCauseOf(response), mayHaveSent: fileMayHaveSent(response.code), ...version };
      }
      const window = response.window === 'main' || response.window === 'separate' ? response.window : null;
      const count = response.beforeCount;
      const last = response.beforeLast;
      const tail = response.beforeTail;
      if (!window || typeof count !== 'number' || !Number.isInteger(count) || count < 0 || (last !== null && typeof last !== 'string')
        || !Array.isArray(tail) || tail.length !== Math.min(count, 8) || !tail.every((item) => typeof item === 'string')) {
        // LineUia 回了成功：已經按了「開啟」，只是回應不完整。
        return { ok: false, code: 'file_dialog_bad_response', mayHaveSent: true, ...version };
      }
      return { ok: true, window, before: { count, last, tail: tail as string[] }, lineVersion: lineVersion ?? null };
    },
  };
}
