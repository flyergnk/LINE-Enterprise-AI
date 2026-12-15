// UIA 送出元件測試的假資料：假聊天室名稱、假訊息、假路徑、LineUia 假回應與預期結果。不含任何真實使用者資料。
import type { UiaResponse } from '../index.js';
import { MEASURED_VERSION } from './uia.js';

/** 回應表的一格：固定回應，或依參數決定回應（參數對才回成功）。 */
export type SendTableEntry = UiaResponse | ((params: Record<string, unknown>) => UiaResponse);
/** 回應表沒有這個指令時的假回應。 */
export const MISSING_TABLE_RESPONSE: UiaResponse = { ok: false, code: 'uia_test_missing' };
/** 一筆「LineUia 回應 → 元件輸出」的案例。 */
export interface SendCase {
  response: UiaResponse;
  expected: Record<string, unknown>;
}

export const SEND_NAME = 'Fake Person A';
export const SEND_TEXT = '測試訊息 Fake text';
export const SEND_IMAGE_PATH = 'C:\\Fake\\photo.png';
export const SEND_FILE_PATH = 'C:\\Fake\\report.pdf';

export const RESULT_CONFIG = { timeoutMs: 5000, pollMs: 250, settleMs: 1500 };
export const MEDIA_RESULT_CONFIG = { timeoutMs: 15000, pollMs: 250, settleMs: 1500, imageAlertWatchMs: 3000, fileAlertWatchMs: 12000 };
export const SEND_ACTION_CONFIG = { fillTimeoutMs: 1500, fillPollMs: 100, idleMs: 1500, idleWaitMs: 10000 };
export const IMAGE_PASTE_CONFIG = { timeoutMs: 3000, pollMs: 100, idleMs: 1500, idleWaitMs: 10000 };
export const FILE_DIALOG_CONFIG = { dialogTimeoutMs: 5000, pollMs: 50 };

/** 帶實測版本的 LineUia 失敗回應。 */
export const uiaFail = (code: string, extra: Record<string, unknown> = {}): UiaResponse => ({ ok: false, code, version: MEASURED_VERSION, ...extra });
/** 以回應的 version 補上 lineVersion 的失敗預期結果。 */
const failCase = (response: UiaResponse, expected: Record<string, unknown>): SendCase => ({
  response, expected: { ok: false, ...expected, ...(response.version ? { lineVersion: response.version } : {}) },
});

const LAST_B = 'Fake Person B, 早安, 上午 9:00';
const TAIL_AB = ['Fake Person A, 早, 上午 8:00', LAST_B];

// ── 狀態檢查 ──
export const STATE_OK_ENTRY: SendTableEntry = (p) =>
  (p.title === SEND_NAME ? { ok: true, version: MEASURED_VERSION, window: 'separate', inputFocused: false } : uiaFail('uia_state_chat_not_found'));
export const STATE_OK_EXPECTED = { ok: true, window: 'separate', inputFocused: false, lineVersion: MEASURED_VERSION };

export const STATE_FAILURE_CASES: SendCase[] = ([
  ['uia_state_draft_present', 'state_check_draft_present'],
  ['uia_state_not_chat_tab', 'state_check_not_chat_tab'],
  ['uia_state_chat_not_found', 'state_check_chat_not_found'],
  ['uia_open_title_ambiguous', 'state_check_chat_not_found'],
  ['uia_state_input_not_found', 'state_check_failed'],
  ['uia_client_timeout', 'state_check_failed'],
] as const).map(([cause, code]) => ({ response: uiaFail(cause), expected: { ok: false, code, cause, lineVersion: MEASURED_VERSION } }));

/** LineUia 無法啟動時，各元件保留整串代碼。 */
export const SPAWN_FAILED: UiaResponse = { ok: false, code: 'uia_client_spawn_failed', cause: 'ENOENT' };
export const SPAWN_FAILED_STATE_EXPECTED = { ok: false, code: 'state_check_failed', cause: 'uia_client_spawn_failed:ENOENT' };
export const SPAWN_FAILED_RESULT_BEFORE = { count: 1, last: null };
export const SPAWN_FAILED_RESULT_EXPECTED = { ok: false, code: 'result_check_failed', cause: 'uia_client_spawn_failed:ENOENT' };
export const SPAWN_FAILED_ACTION_EXPECTED = { ok: false, cause: 'uia_client_spawn_failed:ENOENT' };

export const STATE_BAD_RESPONSE: UiaResponse = { ok: true, window: 'main' };
export const STATE_BAD_EXPECTED = { ok: false, code: 'state_check_bad_response' };

// ── 文字輸入 ──
export const FILL_OK_ENTRY: SendTableEntry = (p) => (p.title === SEND_NAME && p.text === SEND_TEXT && p.timeoutMs === 1500 && p.pollMs === 100
  && p.idleMs === 1500 && p.idleWaitMs === 10000
  ? { ok: true, version: MEASURED_VERSION, window: 'main', inputTick: 4294966000, mode: 'foreground' } : uiaFail('uia_argument_invalid'));
export const FILL_OK_EXPECTED = { ok: true, window: 'main', lineVersion: MEASURED_VERSION, gate: { inputTick: 4294966000 }, inputMode: 'foreground' };

export const FILL_FAILURE_CASES: SendCase[] = [
  // 不打擾使用者：一直在操作、途中有輸入（2026-12-09）。
  { response: uiaFail('uia_user_active'),
    expected: { ok: false, code: 'send_action_user_busy', cause: 'uia_user_active', lineVersion: MEASURED_VERSION } },
  { response: uiaFail('uia_user_input', { cleared: true }),
    expected: { ok: false, code: 'send_action_user_busy', cause: 'uia_user_input', cleared: true, lineVersion: MEASURED_VERSION } },
  // F3〈標註〉：選不到標註。
  { response: uiaFail('uia_mention_not_found', { cleared: true }),
    expected: { ok: false, code: 'send_action_mention_failed', cause: 'uia_mention_not_found', cleared: true, lineVersion: MEASURED_VERSION } },
  // 舊版 LineUia 沒有 inputTick：gate 為 null（不比對、不還原前景）。
  { response: { ok: true, window: 'separate' }, expected: { ok: true, window: 'separate', lineVersion: null, gate: null, inputMode: null } },
  // 0.1.11 背景模式：LINE 不在前景時不等閒置，inputTick 為 null。
  { response: { ok: true, window: 'separate', mode: 'background', inputTick: null },
    expected: { ok: true, window: 'separate', lineVersion: null, gate: null, inputMode: 'background' } },
  // 0.1.38：基準時的游標位置一起回傳（負座標是左側螢幕）；不是整數就不帶。
  { response: { ok: true, window: 'main', mode: 'background', inputTick: 500, inputCursorX: -1200, inputCursorY: 300 },
    expected: { ok: true, window: 'main', lineVersion: null, gate: { inputTick: 500, inputCursorX: -1200, inputCursorY: 300 }, inputMode: 'background' } },
  { response: { ok: true, window: 'main', mode: 'background', inputTick: 500, inputCursorX: 1.5, inputCursorY: 300 },
    expected: { ok: true, window: 'main', lineVersion: null, gate: { inputTick: 500 }, inputMode: 'background' } },
  { response: uiaFail('uia_state_draft_present'),
    expected: { ok: false, code: 'send_action_draft_present', cause: 'uia_state_draft_present', lineVersion: MEASURED_VERSION } },
  { response: uiaFail('uia_text_mismatch', { cleared: true }),
    expected: { ok: false, code: 'send_action_text_mismatch', cause: 'uia_text_mismatch', cleared: true, lineVersion: MEASURED_VERSION } },
  { response: uiaFail('uia_text_set_failed', { cleared: false }),
    expected: { ok: false, code: 'send_action_text_mismatch', cause: 'uia_text_set_failed', cleared: false, lineVersion: MEASURED_VERSION } },
];

// ── 送出動作（Enter）──
export const ENTER_OK_CASES: SendCase[] = [
  { response: { ok: true, version: MEASURED_VERSION, window: 'main', beforeCount: 2, beforeLast: LAST_B, beforeTail: TAIL_AB },
    expected: { ok: true, window: 'main', before: { count: 2, last: LAST_B, tail: TAIL_AB }, lineVersion: MEASURED_VERSION } },
  { response: { ok: true, window: 'separate', beforeCount: 0, beforeLast: null, beforeTail: [] },
    expected: { ok: true, window: 'separate', before: { count: 0, last: null, tail: [] }, lineVersion: null } },
];

export const ENTER_NOT_SENT_CASES: SendCase[] = ([
  ['uia_send_input_mismatch', 'send_action_input_mismatch'],
  ['uia_send_focus_failed', 'send_action_focus_failed'],
  ['uia_send_window_invalid', 'send_action_failed'],
  ['uia_send_post_failed', 'send_action_failed'],
  ['uia_user_input', 'send_action_user_busy'],
  ['uia_client_spawn_failed', 'send_action_failed'],
] as const).map(([cause, code]) => ({ response: uiaFail(cause), expected: { ok: false, code, cause, mayHaveSent: false, lineVersion: MEASURED_VERSION } }));

const ENTER_BAD_EXPECTED = { ok: false, code: 'send_action_bad_response', mayHaveSent: true };
export const ENTER_MAY_HAVE_SENT_CASES: SendCase[] = [
  ...['uia_client_timeout', 'uia_client_aborted', 'uia_client_bad_response'].map((cause) => ({
    response: { ok: false, code: cause } as UiaResponse, expected: { ok: false, code: 'send_action_failed', cause, mayHaveSent: true },
  })),
  { response: { ok: true, window: 'main', beforeCount: -1, beforeLast: null, beforeTail: [] }, expected: ENTER_BAD_EXPECTED },
  { response: { ok: true, window: 'main', beforeCount: 1, beforeLast: 'Fake', beforeTail: [1] }, expected: ENTER_BAD_EXPECTED },
  // 尾端長度要是 min(項目數, 8)（T6.3 第 2 輪審查 P2）。
  { response: { ok: true, window: 'main', beforeCount: 3, beforeLast: 'Fake', beforeTail: [] }, expected: ENTER_BAD_EXPECTED },
];
/** LineUia 在送鍵前就拒絕的原因：不可能已送出。 */
export const ENTER_NOT_SENT_CAUSE = 'uia_send_focus_failed';
/** 送鍵前失敗時，enterMayHaveSent 的預期結果。 */
export const EXPECTED_ENTER_NOT_SENT_MAY_HAVE_SENT = false;

// ── 結果檢查 ──
export const RESULT_BEFORE = { count: 12, last: LAST_B };
export const RESULT_SENT_ENTRY: SendTableEntry = (p) => (p.title === SEND_NAME && p.text === SEND_TEXT && p.beforeCount === 12
  && p.beforeLast === RESULT_BEFORE.last && p.timeoutMs === 5000 && p.pollMs === 250 && p.settleMs === 1500
  ? { ok: true, version: MEASURED_VERSION, result: 'sent', cleared: false } : uiaFail('uia_argument_invalid'));
export const RESULT_DECIDED_CASES: { entry: SendTableEntry; expected: Record<string, unknown> }[] = [
  { entry: RESULT_SENT_ENTRY, expected: { ok: true, result: 'sent', cleared: false, lineVersion: MEASURED_VERSION } },
  { entry: { ok: true, result: 'failed', cleared: true }, expected: { ok: true, result: 'failed', cleared: true, lineVersion: null } },
];
export const RESULT_FAILURE_CASES: SendCase[] = [
  { response: uiaFail('uia_main_window_not_found'),
    expected: { ok: false, code: 'result_check_failed', cause: 'uia_main_window_not_found', lineVersion: MEASURED_VERSION } },
  { response: { ok: true, result: 'maybe', cleared: false }, expected: { ok: false, code: 'result_check_bad_response' } },
];

export const MEDIA_BEFORE = { count: 12, tail: TAIL_AB };
const MEDIA_RESULT_ENTRY: SendTableEntry = (p) => (p.title === SEND_NAME && p.text === undefined && p.beforeCount === 12
  && JSON.stringify(p.beforeTail) === JSON.stringify(MEDIA_BEFORE.tail) && p.timeoutMs === 15000 && p.pollMs === 250 && p.settleMs === 1500
  && ((p.media === 'image' && p.alertWatchMs === 3000) || (p.media === 'file' && p.alertWatchMs === 12000))
  ? { ok: true, version: MEASURED_VERSION, result: p.media === 'file' ? 'failed' : 'sent', cleared: false, alert: p.media === 'file', alertOpen: false }
  : uiaFail('uia_argument_invalid'));
export const MEDIA_RESULT_CASES: { entry: SendTableEntry; media: 'image' | 'file'; expected: Record<string, unknown> }[] = [
  { entry: MEDIA_RESULT_ENTRY, media: 'image',
    expected: { ok: true, result: 'sent', cleared: false, alert: false, alertOpen: false, lineVersion: MEASURED_VERSION } },
  { entry: MEDIA_RESULT_ENTRY, media: 'file',
    expected: { ok: true, result: 'failed', cleared: false, alert: true, alertOpen: false, lineVersion: MEASURED_VERSION } },
  { entry: { ok: true, result: 'unknown', cleared: false, alert: true, alertOpen: true }, media: 'file',
    expected: { ok: true, result: 'unknown', cleared: false, alert: true, alertOpen: true, lineVersion: null } },
  { entry: { ok: true, result: 'sent', cleared: false, alert: false }, media: 'file', expected: { ok: false, code: 'result_check_bad_response' } },
];

// ── 貼上圖片 ──
export const PASTE_OK_ENTRY: SendTableEntry = (p) => (p.title === SEND_NAME && p.path === SEND_IMAGE_PATH && p.timeoutMs === 3000 && p.pollMs === 100
  && p.idleMs === 1500 && p.idleWaitMs === 10000
  ? { ok: true, version: MEASURED_VERSION, window: 'separate', restored: true, droppedFormats: 1, inputTick: 120 }
  : uiaFail('uia_argument_invalid'));
export const PASTE_OK_EXPECTED = { ok: true, window: 'separate', restored: true, droppedFormats: 1, lineVersion: MEASURED_VERSION,
  gate: { inputTick: 120 }, inputMode: 'foreground' };
/** 背景貼上（右鍵選單「貼上」）：沒有 inputTick，送出不比對使用者輸入。 */
export const PASTE_BACKGROUND_RESPONSE: UiaResponse = { ok: true, version: MEASURED_VERSION, window: 'main', restored: true, droppedFormats: 0, inputTick: null,
  mode: 'background' };
export const PASTE_BACKGROUND_EXPECTED = { ok: true, window: 'main', restored: true, droppedFormats: 0, lineVersion: MEASURED_VERSION,
  gate: null, inputMode: 'background' };

// ── 前景（開聊天室前記下、結果確定後還原）──
export const RESTORE_RESULT_CASES: { response: UiaResponse; expected: Record<string, unknown> }[] = [
  { response: { ok: true, decision: 'restore', restored: true, method: 'uia_focus' }, expected: { decision: 'restore', restored: true, method: 'uia_focus' } },
  { response: { ok: true, decision: 'skip_user_moved', restored: false, method: null },
    expected: { decision: 'skip_user_moved', restored: false, method: null } },
  { response: uiaFail('uia_line_not_running'), expected: { decision: 'uia_line_not_running', restored: false, method: null } },
  { response: { ok: true, decision: 'restore' }, expected: { decision: 'restore_bad_response', restored: false, method: null } },
];

export const PASTE_FAILURE_CASES: SendCase[] = [
  failCase(uiaFail('uia_user_active'), { code: 'clipboard_user_busy', cause: 'uia_user_active' }),
  failCase(uiaFail('uia_state_draft_present'), { code: 'clipboard_draft_present', cause: 'uia_state_draft_present' }),
  failCase(uiaFail('uia_clipboard_busy'), { code: 'clipboard_busy', cause: 'uia_clipboard_busy' }),
  failCase(uiaFail('uia_clipboard_changed'), { code: 'clipboard_busy', cause: 'uia_clipboard_changed' }),
  failCase(uiaFail('uia_image_unreadable'), { code: 'clipboard_image_unreadable', cause: 'uia_image_unreadable' }),
  failCase(uiaFail('uia_paste_alert', { cleared: true }), { code: 'clipboard_paste_failed', cause: 'uia_paste_alert', cleared: true }),
  failCase(uiaFail('uia_paste_mismatch', { cleared: false }), { code: 'clipboard_paste_failed', cause: 'uia_paste_mismatch', cleared: false }),
  failCase(uiaFail('uia_alert_preexisting'), { code: 'clipboard_paste_failed', cause: 'uia_alert_preexisting' }),
  failCase(uiaFail('uia_alert_close_failed'), { code: 'clipboard_paste_failed', cause: 'uia_alert_close_failed' }),
  failCase({ ok: false, code: 'uia_client_spawn_failed', cause: 'ENOENT' }, { code: 'clipboard_failed', cause: 'uia_client_spawn_failed:ENOENT' }),
  { response: { ok: true, window: 'main', restored: 'yes', droppedFormats: 0 }, expected: { ok: false, code: 'clipboard_bad_response' } },
];

export const IMAGE_ENTER_ENTRY: SendTableEntry = (p) => (p.title === SEND_NAME && p.media === 'image' && p.text === undefined
  ? { ok: true, window: 'main', beforeCount: 2, beforeLast: 'Fake failed file', beforeTail: ['Fake a', 'Fake failed file'] }
  : uiaFail('uia_argument_invalid'));
export const IMAGE_ENTER_EXPECTED = {
  ok: true, window: 'main', before: { count: 2, last: 'Fake failed file', tail: ['Fake a', 'Fake failed file'] }, lineVersion: null,
};

// ── 檔案對話框 ──
export const FILE_OK_ENTRY: SendTableEntry = (p) => (p.title === SEND_NAME && p.path === SEND_FILE_PATH && p.dialogTimeoutMs === 5000 && p.pollMs === 50
  ? { ok: true, version: MEASURED_VERSION, window: 'main', beforeCount: 1, beforeLast: LAST_B, beforeTail: [LAST_B] } : uiaFail('uia_argument_invalid'));
export const FILE_OK_EXPECTED = { ok: true, window: 'main', before: { count: 1, last: LAST_B, tail: [LAST_B] }, lineVersion: MEASURED_VERSION };

export const FILE_FAILURE_CASES: SendCase[] = [
  failCase(uiaFail('uia_state_draft_present'), { code: 'file_dialog_draft_present', cause: 'uia_state_draft_present', mayHaveSent: false }),
  failCase(uiaFail('uia_file_button_not_found'), { code: 'file_dialog_button_not_found', cause: 'uia_file_button_not_found', mayHaveSent: false }),
  failCase(uiaFail('uia_file_dialog_button_mismatch'), { code: 'file_dialog_not_verified', cause: 'uia_file_dialog_button_mismatch', mayHaveSent: false }),
  failCase(uiaFail('uia_file_dialog_preexisting'), { code: 'file_dialog_not_verified', cause: 'uia_file_dialog_preexisting', mayHaveSent: false }),
  failCase(uiaFail('uia_file_unreadable'), { code: 'file_dialog_failed', cause: 'uia_file_unreadable', mayHaveSent: false }),
  failCase(uiaFail('uia_file_dialog_open_failed'), { code: 'file_dialog_not_verified', cause: 'uia_file_dialog_open_failed', mayHaveSent: false }),
  failCase(uiaFail('uia_file_dialog_navigate_failed'), { code: 'file_dialog_not_verified', cause: 'uia_file_dialog_navigate_failed', mayHaveSent: false }),
  failCase(uiaFail('uia_file_dialog_stuck'), { code: 'file_dialog_stuck', cause: 'uia_file_dialog_stuck', mayHaveSent: true }),
  failCase(uiaFail('uia_file_dialog_close_failed'), { code: 'file_dialog_left_open', cause: 'uia_file_dialog_close_failed', mayHaveSent: false }),
  failCase(uiaFail('uia_file_dialog_close_failed', { cause: 'uia_file_dialog_button_mismatch' }),
    { code: 'file_dialog_left_open', cause: 'uia_file_dialog_close_failed:uia_file_dialog_button_mismatch', mayHaveSent: false }),
  failCase(uiaFail('uia_file_dialog_stuck', { cause: 'uia_file_dialog_open_failed' }),
    { code: 'file_dialog_stuck', cause: 'uia_file_dialog_stuck:uia_file_dialog_open_failed', mayHaveSent: true }),
  failCase({ ok: false, code: 'uia_client_timeout' }, { code: 'file_dialog_failed', cause: 'uia_client_timeout', mayHaveSent: true }),
  { response: { ok: true, window: 'main', beforeCount: 'x', beforeLast: null }, expected: { ok: false, code: 'file_dialog_bad_response', mayHaveSent: true } },
];
/** 檔案對話框在按「開啟」前就失敗的原因：不可能已送出。 */
export const FILE_NOT_SENT_CAUSE = 'uia_file_dialog_text_mismatch';
/** 按「開啟」前失敗時，fileMayHaveSent 的預期結果。 */
export const EXPECTED_FILE_NOT_SENT_MAY_HAVE_SENT = false;
