// F3〈刪除訊息〉「刪除工具」元件：呼叫 LineUia delete_message（訊息定位 → 畫面上沒有時聊天室搜尋 → 右鍵選單 → 選單判斷 → 對話框 → 確認框）。一次性動作：按下確定就回 deleted，不檢查結果、不重試。
// LineBridge 新寫。只依賴 uia-client 的介面，不碰 db。預期 Name 與搜尋字是聊天內容：只傳給 LineUia，不回傳給 agent、不寫 log。
import { uiaCauseOf, type UiaClient } from '../uia-client.js';

/**
 * 刪除工具的錯誤代碼（ARCHITECTURE〈錯誤代碼〉）。下層（LineUia、uia-client）的代碼放在 `cause`。
 * - `delete_action_failed`：還沒按「全員的訊息記錄」就失敗，沒有刪除。
 * - `delete_action_unknown`：按下「全員的訊息記錄」之後失敗、逾時或回應不對，是否刪除不確定。
 */
export const DELETE_ACTION_ERROR_CODES = ['delete_action_failed', 'delete_action_unknown'] as const;
export type DeleteActionErrorCode = typeof DELETE_ACTION_ERROR_CODES[number];

export interface DeleteActionConfig {
  /** 聊天室搜尋字的最大長度（取訊息第一行）。 */
  maxQueryChars: number;
}

export type DeleteActionResult = { ok: true } | { ok: false; code: DeleteActionErrorCode; cause: string };

/** 目標上下相鄰訊息的預期 Name；null 表示那一側不比對。 */
export interface DeleteNeighbors {
  prev: readonly string[] | null;
  next: readonly string[] | null;
}

export interface DeleteAction {
  /**
   * names：去掉已讀欄後的預期 Name（1～4 個）；neighbors：上下相鄰訊息的預期 Name；own：自己的訊息；
   * text：訊息原文（畫面上沒有時拿來做聊天室搜尋）。
   */
  deleteMessage(title: string, chatType: string, names: readonly string[], neighbors: DeleteNeighbors, own: boolean, text: string,
    signal: AbortSignal): Promise<DeleteActionResult>;
}

/** 按下確認之後才會出現的代碼，以及 LineUia 程序可能已經動手但沒有回應的 uia-client 代碼。 */
const UNKNOWN_CAUSES: ReadonlySet<string> = new Set(['uia_delete_result_unknown', 'uia_delete_confirm_mismatch',
  'uia_client_timeout', 'uia_client_aborted', 'uia_client_bad_response']);

/** 純函式：LineUia 的失敗代碼 → 這個元件的代碼。確認框之後的失敗或沒有拿到回應都是結果不明。 */
export function deleteActionCode(cause: string): DeleteActionErrorCode {
  return UNKNOWN_CAUSES.has(cause) ? 'delete_action_unknown' : 'delete_action_failed';
}

/** 純函式：聊天室搜尋字 = 訊息第一個非空白行（去頭尾空白），最多 maxChars 個字元；沒有可用的字回 null（不搜尋）。 */
export function deleteSearchQuery(text: string, maxChars: number): string | null {
  const line = text.split(/\r?\n/).map((part) => part.trim()).find((part) => part.length > 0);
  if (line === undefined) return null;
  return Array.from(line).slice(0, maxChars).join('');
}

export function createDeleteAction(client: UiaClient, config: DeleteActionConfig): DeleteAction {
  return {
    async deleteMessage(title, chatType, names, neighbors, own, text, signal) {
      const query = deleteSearchQuery(text, config.maxQueryChars);
      const response = await client.request('delete_message', { title, chatType, names: [...names], own, ...(query ? { query } : {}),
        ...(neighbors.prev ? { prevNames: [...neighbors.prev] } : {}), ...(neighbors.next ? { nextNames: [...neighbors.next] } : {}) }, signal);
      if (!response.ok) return { ok: false, code: deleteActionCode(response.code), cause: uiaCauseOf(response) };
      if (response.result !== 'deleted') return { ok: false, code: 'delete_action_unknown', cause: 'uia_client_bad_response' };
      return { ok: true };
    },
  };
}
