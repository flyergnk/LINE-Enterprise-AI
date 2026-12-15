// F3 T5.3「狀態檢查」元件（F3〈元件拆分〉、〈送出流程〉第 3 步前）。LineBridge 新寫。
// 呼叫 LineUia check_state：標題相符的已開聊天室剛好一個、在主視窗時在「聊天」分頁、輸入框剛好一個而且是空的。
// 只讀，不改變畫面；輸入框有草稿時拒絕，不讀出、不清除草稿。只依賴 uia-client 的介面，不碰 db。
import { uiaCauseOf, type UiaClient, type UiaResponse } from '../uia-client.js';

/**
 * 狀態檢查的錯誤代碼（ARCHITECTURE〈錯誤代碼〉）。下層（LineUia、uia-client）的代碼放在 `cause`。
 * - `state_check_draft_present`：輸入框已有文字（草稿），不送出、不動草稿（cause：uia_state_draft_present）。
 * - `state_check_not_chat_tab`：聊天室在主視窗，但主視窗不在「聊天」分頁（cause：uia_state_not_chat_tab）。
 * - `state_check_chat_not_found`：沒有剛好一個標題相符的已開聊天室（cause：例如 uia_state_chat_not_found、uia_open_title_ambiguous）。
 * - `state_check_failed`：其他失敗（cause：例如 uia_state_input_not_found、uia_version_unsupported、uia_client_timeout）。
 * - `state_check_bad_response`：LineUia 的成功回應缺少必要欄位。
 */
export const STATE_CHECK_ERROR_CODES = ['state_check_draft_present', 'state_check_not_chat_tab', 'state_check_chat_not_found',
  'state_check_failed', 'state_check_bad_response'] as const;
export type StateCheckErrorCode = typeof STATE_CHECK_ERROR_CODES[number];

export type StateCheckResult =
  | {
    ok: true;
    /** 聊天室開在主視窗（main）或個別視窗（separate）。 */
    window: 'main' | 'separate';
    /** 鍵盤焦點目前是否在輸入框；送出動作會再確認並移過去，這裡只回報。 */
    inputFocused: boolean;
    lineVersion: string | null;
  }
  | { ok: false; code: StateCheckErrorCode; cause?: string; lineVersion?: string };

export interface StateChecker {
  check(title: string, signal: AbortSignal, chatType?: string): Promise<StateCheckResult>;
}

const CHAT_NOT_FOUND_CAUSES: ReadonlySet<string> = new Set(['uia_state_chat_not_found', 'uia_open_title_ambiguous', 'uia_chat_kind_mismatch']);

/** 純函式：LineUia 的失敗代碼 → 狀態檢查的代碼。 */
export function stateCheckCode(cause: string): StateCheckErrorCode {
  if (cause === 'uia_state_draft_present') return 'state_check_draft_present';
  if (cause === 'uia_state_not_chat_tab') return 'state_check_not_chat_tab';
  if (CHAT_NOT_FOUND_CAUSES.has(cause)) return 'state_check_chat_not_found';
  return 'state_check_failed';
}

function versionOf(response: UiaResponse): string | undefined {
  return typeof response.version === 'string' ? response.version : undefined;
}

export function createStateChecker(client: UiaClient): StateChecker {
  return {
    async check(title, signal, chatType) {
      const response = await client.request('check_state', { title, ...(chatType ? { chatType } : {}) }, signal);
      const lineVersion = versionOf(response);
      if (!response.ok) {
        return { ok: false, code: stateCheckCode(response.code), cause: uiaCauseOf(response), ...(lineVersion ? { lineVersion } : {}) };
      }
      if ((response.window !== 'main' && response.window !== 'separate') || typeof response.inputFocused !== 'boolean') {
        return { ok: false, code: 'state_check_bad_response', ...(lineVersion ? { lineVersion } : {}) };
      }
      return { ok: true, window: response.window, inputFocused: response.inputFocused, lineVersion: lineVersion ?? null };
    },
  };
}
