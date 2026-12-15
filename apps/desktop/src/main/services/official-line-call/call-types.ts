// F9 通話狀態的型別（call/ 內部共用；對外從 index.ts 取得）。
import type { ChatType } from '@line-agent/contracts';

export type CallPhase = 'none' | 'ringing' | 'active';

/** get_call_state 的結果。phase 是 none 時其他欄位都是 null。 */
export interface CallState {
  phase: CallPhase;
  callId: string | null;
  chatId: string | null;
  title: string | null;
  chatType: ChatType | null;
  media: 'voice' | 'video' | null;
  camera: boolean | null;
}

export const NO_CALL: CallState = { phase: 'none', callId: null, chatId: null, title: null, chatType: null, media: null, camera: null };
