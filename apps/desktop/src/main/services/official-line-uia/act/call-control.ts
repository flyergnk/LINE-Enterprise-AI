// F9 T11.6「通話」元件：呼叫 LineUia call_state、call_action（F9〈LINE 通話視窗〉）。LineBridge 新寫。
// 只依賴 uia-client，不碰 db、call、permissions；聊天室對應由呼叫者做。回應裡的聊天室名稱不寫 log。
import { uiaCauseOf, type UiaClient, type UiaResponse } from '../uia-client.js';

export type ObservedCallState =
  | { phase: 'none'; locked: boolean }
  | { phase: 'ringing' | 'active'; locked: boolean; kind: 'direct' | 'group' | null; media: 'voice' | 'video'; title: string | null;
    camera: boolean | null };

export type CallControlAction = 'answer' | 'decline' | 'hang_up' | 'set_camera';

/**
 * 通話元件的錯誤代碼（ARCHITECTURE〈錯誤代碼〉）；LineUia 的代碼放在 cause。
 * - `call_watch_unavailable`：讀不到通話狀態（LINE 沒開、白名單沒有 call、回應形狀不對）。
 * - `call_not_ringing`、`call_not_active`：LINE 上沒有對應的來電或通話。
 * - `call_action_unavailable`：這個動作沒有背景方式（例如視訊通話的鏡頭）。
 * - `call_action_failed`：其他失敗。
 */
export type CallControlErrorCode = 'call_watch_unavailable' | 'call_not_ringing' | 'call_not_active' | 'call_action_unavailable' | 'call_action_failed';

/** 純函式：call_state 的回應 → 通話狀態；形狀不對回 null。 */
export function parseCallState(response: Record<string, unknown>): ObservedCallState | null {
  const locked = response.locked === true;
  if (response.phase === 'none') return { phase: 'none', locked };
  if (response.phase !== 'ringing' && response.phase !== 'active') return null;
  const media = response.media === 'voice' || response.media === 'video' ? response.media : null;
  if (!media) return null;
  const kind = response.kind === 'direct' || response.kind === 'group' ? response.kind : null;
  const title = typeof response.title === 'string' && response.title.length > 0 ? response.title : null;
  const camera = typeof response.camera === 'boolean' ? response.camera : null;
  return { phase: response.phase, locked, kind, media, title, camera };
}

/** 純函式：call_action 的失敗代碼 → 這個元件的代碼。 */
export function callActionCode(code: string): CallControlErrorCode {
  if (code === 'uia_call_not_ringing') return 'call_not_ringing';
  if (code === 'uia_call_not_active') return 'call_not_active';
  if (code === 'uia_call_action_unavailable') return 'call_action_unavailable';
  if (code === 'uia_call_unsupported') return 'call_watch_unavailable';
  return 'call_action_failed';
}

export interface CallControl {
  read(signal: AbortSignal): Promise<{ ok: true; call: ObservedCallState } | { ok: false; code: CallControlErrorCode; cause: string }>;
  act(action: CallControlAction, signal: AbortSignal): Promise<{ ok: true } | { ok: false; code: CallControlErrorCode; cause: string }>;
}

export function createCallControl(client: UiaClient): CallControl {
  return {
    async read(signal) {
      const response: UiaResponse = await client.request('call_state', {}, signal);
      if (!response.ok) return { ok: false, code: 'call_watch_unavailable', cause: uiaCauseOf(response) };
      const call = parseCallState(response);
      return call ? { ok: true, call } : { ok: false, code: 'call_watch_unavailable', cause: 'call_state_bad_response' };
    },
    async act(action, signal) {
      const response: UiaResponse = await client.request('call_action', { action }, signal);
      return response.ok ? { ok: true } : { ok: false, code: callActionCode(response.code), cause: uiaCauseOf(response) };
    },
  };
}
