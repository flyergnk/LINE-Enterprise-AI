import type { FailedAgentEvent } from './agent-self-heal.js';

/**
 * 階段⑧a：Hermes resume 型失敗的指紋偵測（純決策函式，無副作用，可獨立單測）。
 *
 * 背景（本機 Hermes Agent v0.23.6 實測）：Hermes job 的 `--resume` 續用有兩種失敗型：
 * - resume 不存在的 session：hermes EXIT 1，result 事件帶 "No session found matching 'local-<hex>'..."。
 * - session 建立時的工具政策與本次 `-t` 白名單不同：hermes EXIT 2，result 事件帶
 *   "Resume retains gateway session policy; creation overrides are unsupported on resume. -t/--toolsets differs ..."。
 * 兩者都經 bridge 的 redactSensitive 處理後落入通用的 PROVIDER_FAILED 失敗事件（message 帶原文指紋），
 * 錯誤碼層面無從區分，因此偵測只能靠文字指紋。
 *
 * 指紋是 CLI 的固定文字，不含用戶內容或敏感資訊；比對不分大小寫。
 * detail 一併檢查是防禦性的：現行 contracts 的 detail 是有界小寫 slug（^[a-z_]{1,60}$），
 * 容不下指紋文字，但契約放寬時此函式不必再改。
 */
const HERMES_RESUME_FAILURE_FINGERPRINTS: readonly string[] = [
  'no session found',
  'unsupported on resume',
  '--toolsets differs',
];

/** 失敗事件的 message 或 detail 含任一 Hermes resume 型指紋時回傳 true。 */
export function isHermesResumeFailure(event: FailedAgentEvent): boolean {
  for (const text of [event.message, event.detail]) {
    if (typeof text !== 'string' || text === '') continue;
    const lower = text.toLowerCase();
    if (HERMES_RESUME_FAILURE_FINGERPRINTS.some((fingerprint) => lower.includes(fingerprint))) return true;
  }
  return false;
}
