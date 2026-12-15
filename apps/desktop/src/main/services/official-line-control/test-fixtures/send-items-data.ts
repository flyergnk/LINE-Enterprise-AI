// Fake data of the send flow tests. Ports of LineBridge tests/fixtures/send-to-target-data.ts and send-file.ts (fake chat names, texts, paths and UIA results; no real data).

export const SEND_TITLE = 'Fake Group B';
export const SEND_OTHER_TITLE = 'Another Fake Name';
export const SEND_ACCOUNT = 'acc-primary';
export const SEND_GROUP = { chatType: 'group', chatId: 'cfake0000000000000000000000000001' };
export const SEND_COMMUNITY = { chatType: 'community', chatId: 'mfake0000000000000000000000000002' };
export const SEND_THREAD = { chatType: 'thread', chatId: 'tfake0000000000000000000000000003' };

/** The text decides the result of the fake UIA parts. */
export const SEND_TEXT = {
  sent1: 'Fake sent 1', sent2: 'Fake sent 2', fillFailed: 'Fake fill failed', enterLost: 'Fake enter lost', enterRefused: 'Fake enter refused',
  failed: 'Fake failed', unknown: 'Fake unknown',
};
export type FakeTextOutcome = 'sent' | 'fill_failed' | 'enter_lost' | 'enter_refused' | 'failed' | 'unknown';
export const SEND_TEXT_OUTCOMES: Record<string, FakeTextOutcome> = {
  [SEND_TEXT.sent1]: 'sent', [SEND_TEXT.sent2]: 'sent', [SEND_TEXT.fillFailed]: 'fill_failed', [SEND_TEXT.enterLost]: 'enter_lost',
  [SEND_TEXT.enterRefused]: 'enter_refused', [SEND_TEXT.failed]: 'failed', [SEND_TEXT.unknown]: 'unknown',
};

export const SEND_PATH = { sentPng: 'C:\\Fake\\sent.png', sentPdf: 'C:\\Fake\\sent.pdf', dialogStuck: 'C:\\Fake\\dialog stuck.pdf' };

export type FakeFileOutcome = 'sent' | 'paste_failed' | 'enter_lost' | 'dialog_refused' | 'dialog_stuck' | 'alert' | 'unknown';
/** The path decides the file check and the result of the fake UIA parts. */
export const FAKE_SEND_FILES: Record<string, { check: { ok: true; media: 'image' | 'file' } | { ok: false; code: string }; outcome?: FakeFileOutcome }> = {
  'C:\\Fake\\sent.png': { check: { ok: true, media: 'image' }, outcome: 'sent' },
  'C:\\Fake\\sent.pdf': { check: { ok: true, media: 'file' }, outcome: 'sent' },
  'C:\\Fake\\paste failed.png': { check: { ok: true, media: 'image' }, outcome: 'paste_failed' },
  'C:\\Fake\\enter lost.png': { check: { ok: true, media: 'image' }, outcome: 'enter_lost' },
  'C:\\Fake\\dialog refused.pdf': { check: { ok: true, media: 'file' }, outcome: 'dialog_refused' },
  'C:\\Fake\\dialog stuck.pdf': { check: { ok: true, media: 'file' }, outcome: 'dialog_stuck' },
  'C:\\Fake\\alert.pdf': { check: { ok: true, media: 'file' }, outcome: 'alert' },
  'C:\\Fake\\unknown.png': { check: { ok: true, media: 'image' }, outcome: 'unknown' },
  'C:\\Fake\\blocked.exe': { check: { ok: false, code: 'official_line_send_file_blocked' } },
  'C:\\Fake\\huge.zip': { check: { ok: false, code: 'official_line_send_file_too_large' } },
};

export const FAKE_BEFORE = { count: 3, last: 'Fake Person A, 早安, 上午 9:00', tail: ['Fake Person A, 早安, 上午 9:00'] };
const ENTERED = { ok: true as const, window: 'main' as const, before: FAKE_BEFORE, lineVersion: null };
const FILLED = { ok: true as const, window: 'main' as const, lineVersion: null, gate: null, inputMode: 'background' as const };
const PASTED = { ok: true as const, window: 'main' as const, restored: true, droppedFormats: 0, lineVersion: null, gate: null, inputMode: 'background' as const };
const RESULT = (result: 'sent' | 'failed' | 'unknown') => ({ ok: true as const, result, cleared: false, lineVersion: null });
const MEDIA_RESULT = (result: 'sent' | 'failed' | 'unknown') => ({ ok: true as const, result, cleared: false, alert: false, alertOpen: false, lineVersion: null });

export const FAKE_UIA_FAILURES = {
  fillFailed: { ok: false as const, code: 'send_action_text_mismatch' as const, cause: 'uia_text_set_failed' },
  enterLost: { ok: false as const, code: 'send_action_failed' as const, cause: 'uia_client_timeout', mayHaveSent: true },
  enterRefused: { ok: false as const, code: 'send_action_input_mismatch' as const, cause: 'uia_send_input_mismatch', mayHaveSent: false },
  pasteFailed: { ok: false as const, code: 'clipboard_paste_failed' as const, cause: 'uia_paste_mismatch' },
  imageEnterLost: { ok: false as const, code: 'send_action_failed' as const, cause: 'uia_client_timeout', mayHaveSent: true },
  dialogRefused: { ok: false as const, code: 'file_dialog_not_verified' as const, cause: 'uia_file_dialog_button_mismatch', mayHaveSent: false },
  dialogStuck: { ok: false as const, code: 'file_dialog_stuck' as const, cause: 'uia_file_dialog_stuck', mayHaveSent: true },
};

/** Text outcome -> responses of fill, Enter and the result check. */
export function textResponses(text: string) {
  switch (SEND_TEXT_OUTCOMES[text] ?? 'sent') {
    case 'fill_failed': return { fill: FAKE_UIA_FAILURES.fillFailed, enter: ENTERED, check: RESULT('sent') };
    case 'enter_lost': return { fill: FILLED, enter: FAKE_UIA_FAILURES.enterLost, check: RESULT('sent') };
    case 'enter_refused': return { fill: FILLED, enter: FAKE_UIA_FAILURES.enterRefused, check: RESULT('sent') };
    case 'failed': return { fill: FILLED, enter: ENTERED, check: RESULT('failed') };
    case 'unknown': return { fill: FILLED, enter: ENTERED, check: RESULT('unknown') };
    default: return { fill: FILLED, enter: ENTERED, check: RESULT('sent') };
  }
}

/** File outcome -> responses of paste, image Enter, dialog and the media result check. */
export function mediaResponses(path: string) {
  switch (FAKE_SEND_FILES[path]?.outcome ?? 'sent') {
    case 'paste_failed': return { paste: FAKE_UIA_FAILURES.pasteFailed, enter: ENTERED, dialog: ENTERED, check: MEDIA_RESULT('sent') };
    case 'enter_lost': return { paste: PASTED, enter: FAKE_UIA_FAILURES.imageEnterLost, dialog: ENTERED, check: MEDIA_RESULT('sent') };
    case 'dialog_refused': return { paste: PASTED, enter: ENTERED, dialog: FAKE_UIA_FAILURES.dialogRefused, check: MEDIA_RESULT('sent') };
    case 'dialog_stuck': return { paste: PASTED, enter: ENTERED, dialog: FAKE_UIA_FAILURES.dialogStuck, check: MEDIA_RESULT('sent') };
    case 'alert': return { paste: PASTED, enter: ENTERED, dialog: ENTERED, check: MEDIA_RESULT('failed') };
    case 'unknown': return { paste: PASTED, enter: ENTERED, dialog: ENTERED, check: MEDIA_RESULT('unknown') };
    default: return { paste: PASTED, enter: ENTERED, dialog: ENTERED, check: MEDIA_RESULT('sent') };
  }
}

/** sendText: text -> expected item state. */
export const SEND_TEXT_CASES: Array<[string, unknown]> = [
  ['Fake sent 1', { state: 'sent' }],
  ['Fake fill failed', { state: 'failed', code: 'send_action_text_mismatch', cause: 'uia_text_set_failed' }],
  ['Fake enter refused', { state: 'failed', code: 'send_action_input_mismatch', cause: 'uia_send_input_mismatch' }],
  ['Fake enter lost', { state: 'unknown', code: 'send_action_failed', cause: 'uia_client_timeout' }],
  ['Fake failed', { state: 'failed', code: 'official_line_send_result_failed' }],
  ['Fake unknown', { state: 'unknown', code: 'official_line_send_result_unknown' }],
];

/** sendMedia: path, media, expected item state. */
export const SEND_MEDIA_CASES: Array<[string, 'image' | 'file', unknown]> = [
  ['C:\\Fake\\sent.png', 'image', { state: 'sent' }],
  ['C:\\Fake\\sent.pdf', 'file', { state: 'sent' }],
  ['C:\\Fake\\paste failed.png', 'image', { state: 'failed', code: 'clipboard_paste_failed', cause: 'uia_paste_mismatch' }],
  ['C:\\Fake\\enter lost.png', 'image', { state: 'unknown', code: 'send_action_failed', cause: 'uia_client_timeout' }],
  ['C:\\Fake\\dialog refused.pdf', 'file', { state: 'failed', code: 'file_dialog_not_verified', cause: 'uia_file_dialog_button_mismatch' }],
  ['C:\\Fake\\dialog stuck.pdf', 'file', { state: 'unknown', code: 'file_dialog_stuck', cause: 'uia_file_dialog_stuck' }],
  ['C:\\Fake\\alert.pdf', 'file', { state: 'failed', code: 'official_line_send_result_failed' }],
  ['C:\\Fake\\unknown.png', 'image', { state: 'unknown', code: 'official_line_send_result_unknown' }],
];

/** A local path starts a file item; any other string is a text item. */
export function sendItemsOf(texts: string[]) {
  return texts.map((text) => (text.startsWith('C:\\') ? { type: 'file' as const, path: text } : { type: 'text' as const, text }));
}

/** Invalid arguments of the contract: the base arguments, then the override. */
export const INVALID_SEND_INPUTS: { texts: string[]; override: Record<string, unknown> }[] = [
  { texts: [], override: { items: [] } },
  { texts: ['Fake\nline'], override: {} },
  { texts: ['   '], override: {} },
  { texts: [SEND_TEXT.sent1], override: { items: [{ type: 'image', path: 'C:\\Fake\\sent.png' }] } },
  { texts: [SEND_TEXT.sent1], override: { items: [{ type: 'file', path: 'C:\\Fake\\a\nb.pdf' }] } },
  { texts: [SEND_TEXT.sent1], override: { items: [{ type: 'file', path: '' }] } },
  { texts: [SEND_TEXT.sent1], override: { items: [{ type: 'file', text: 'C:\\Fake\\sent.pdf' }] } },
  { texts: [SEND_TEXT.sent1], override: { extra: 1 } },
  { texts: [SEND_TEXT.sent1], override: { title: '' } },
];
