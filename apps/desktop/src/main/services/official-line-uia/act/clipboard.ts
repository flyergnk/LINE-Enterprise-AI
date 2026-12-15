// F3 T6.3「送圖片」元件（F3〈送檔案〉方案 (a)、〈已決定〉；ARCHITECTURE：clipboard.ts）。LineBridge 新寫。
// 呼叫 LineUia paste_image：輸入框是空的 → 備份剪貼簿 → 放入 CF_DIB + PNG → 確認剪貼簿還是自己放的、前景是這個聊天室的視窗 →
// Ctrl+V → 等輸入框變成圖片草稿（U+FFFC + \n）→ 還原剪貼簿（sequence 沒變才還原）。出現 LINE 提示視窗就關閉（不選格式）並失敗。
// 貼上不會送出；送出由送出動作（send-action.ts pressImageEnter）做。只依賴 uia-client 的介面，不碰 db。
// 檔案路徑只傳給 LineUia，不寫 log。
import { inputGateOf, uiaCauseOf, type InputGate, type UiaClient, type UiaResponse } from '../uia-client.js';

/**
 * 送圖片的錯誤代碼（ARCHITECTURE〈錯誤代碼〉）。下層（LineUia、uia-client）的代碼放在 `cause`。這些失敗都沒有送出
 * （貼上不會送出；有留下自己貼的草稿時 LineUia 已清掉，`cleared`）。
 * - `clipboard_draft_present`：輸入框已有文字（cause：uia_state_draft_present）。
 * - `clipboard_busy`：剪貼簿被別的程式佔用或在貼上前被改掉（cause：uia_clipboard_busy、uia_clipboard_changed）。
 * - `clipboard_image_unreadable`：檔案讀不到或不是能解碼的圖片（cause：uia_file_unreadable、uia_image_unreadable）。
 * - `clipboard_paste_failed`：焦點、前景不對，或貼上後輸入框不是圖片草稿、LINE 跳出提示視窗
 *   （cause：uia_paste_focus_failed、uia_paste_mismatch、uia_paste_alert、uia_alert_preexisting、uia_alert_close_failed（提示視窗還開著））。
 * - `clipboard_user_busy`：使用者一直在操作，或貼上前有新輸入，沒有貼上（cause：uia_user_active、uia_user_input）。
 * - `clipboard_failed`：其他失敗（cause：例如 uia_state_chat_not_found、uia_client_timeout）。
 * - `clipboard_bad_response`：LineUia 的成功回應缺少必要欄位。
 */
export const CLIPBOARD_ERROR_CODES = ['clipboard_draft_present', 'clipboard_busy', 'clipboard_image_unreadable', 'clipboard_paste_failed',
  'clipboard_user_busy', 'clipboard_failed', 'clipboard_bad_response'] as const;
export type ClipboardErrorCode = typeof CLIPBOARD_ERROR_CODES[number];

export interface ImagePasteConfig {
  /** 等輸入框變成圖片草稿的上限與輪詢間隔（毫秒；LineUia 的範圍 500～10000、25～1000）。 */
  timeoutMs: number;
  pollMs: number;
  /** 不打擾使用者：閒置多久才貼、最多等多久（毫秒；LineUia 範圍 0～60000）。 */
  idleMs: number;
  idleWaitMs: number;
}

export type PasteImageResult =
  | { ok: true; window: 'main' | 'separate'; /** 剪貼簿是否還原（被別的程式改過就不還原）。 */ restored: boolean; droppedFormats: number; lineVersion: string | null;
    gate: InputGate | null; /** background：右鍵選單「貼上」，沒有切前景；foreground：Ctrl+V。 */ inputMode: 'background' | 'foreground' }
  | { ok: false; code: ClipboardErrorCode; cause?: string; cleared?: boolean; lineVersion?: string };

export interface ImagePaster {
  pasteImage(title: string, path: string, signal: AbortSignal, chatType?: string): Promise<PasteImageResult>;
}

/** 純函式：paste_image 的失敗代碼 → 這個元件的代碼。 */
export function pasteImageCode(cause: string): ClipboardErrorCode {
  if (cause === 'uia_state_draft_present') return 'clipboard_draft_present';
  if (cause === 'uia_clipboard_busy' || cause === 'uia_clipboard_changed') return 'clipboard_busy';
  if (cause === 'uia_file_unreadable' || cause === 'uia_image_unreadable') return 'clipboard_image_unreadable';
  if (cause === 'uia_paste_focus_failed' || cause === 'uia_paste_mismatch' || cause === 'uia_paste_alert' || cause === 'uia_alert_preexisting'
    || cause === 'uia_alert_close_failed') {
    return 'clipboard_paste_failed';
  }
  if (cause === 'uia_user_active' || cause === 'uia_user_input') return 'clipboard_user_busy';
  return 'clipboard_failed';
}

function versionOf(response: UiaResponse): string | undefined {
  return typeof response.version === 'string' ? response.version : undefined;
}

export function createImagePaster(client: UiaClient, config: ImagePasteConfig): ImagePaster {
  return {
    async pasteImage(title, path, signal, chatType) {
      const response = await client.request('paste_image', { title, path, timeoutMs: config.timeoutMs, pollMs: config.pollMs,
        idleMs: config.idleMs, idleWaitMs: config.idleWaitMs, ...(chatType ? { chatType } : {}) }, signal);
      const lineVersion = versionOf(response);
      const version = lineVersion ? { lineVersion } : {};
      if (!response.ok) {
        const cleared = typeof response.cleared === 'boolean' ? { cleared: response.cleared } : {};
        return { ok: false, code: pasteImageCode(response.code), cause: uiaCauseOf(response), ...cleared, ...version };
      }
      const window = response.window === 'main' || response.window === 'separate' ? response.window : null;
      const dropped = response.droppedFormats;
      if (!window || typeof response.restored !== 'boolean' || typeof dropped !== 'number' || !Number.isInteger(dropped) || dropped < 0) {
        return { ok: false, code: 'clipboard_bad_response', ...version };
      }
      return { ok: true, window, restored: response.restored, droppedFormats: dropped, lineVersion: lineVersion ?? null,
        gate: inputGateOf(response), inputMode: response.mode === 'background' ? 'background' : 'foreground' };
    },
  };
}
