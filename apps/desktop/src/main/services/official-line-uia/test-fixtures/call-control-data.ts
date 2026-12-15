// T11.6 通話元件：LineUia call_state 回應 → 通話狀態；call_action 代碼 → 元件代碼（假名稱）。
export const CALL_STATE_PARSE_CASES = [
  { name: 'no call', response: { ok: true, phase: 'none', locked: false }, expected: { phase: 'none', locked: false } },
  { name: 'a 1:1 voice call ringing with an OCR name',
    response: { ok: true, phase: 'ringing', locked: false, kind: 'direct', media: 'voice', title: 'Fake A', camera: false },
    expected: { phase: 'ringing', locked: false, kind: 'direct', media: 'voice', title: 'Fake A', camera: false } },
  { name: 'a ringing call while locked has no name',
    response: { ok: true, phase: 'ringing', locked: true, kind: 'direct', media: 'video', title: null, camera: false },
    expected: { phase: 'ringing', locked: true, kind: 'direct', media: 'video', title: null, camera: false } },
  { name: 'an active video call whose kind and camera are unknown',
    response: { ok: true, phase: 'active', locked: false, kind: null, media: 'video', title: 'Fake G', camera: null },
    expected: { phase: 'active', locked: false, kind: null, media: 'video', title: 'Fake G', camera: null } },
  { name: 'an empty title is no title',
    response: { ok: true, phase: 'active', locked: false, kind: 'group', media: 'voice', title: '', camera: false },
    expected: { phase: 'active', locked: false, kind: 'group', media: 'voice', title: null, camera: false } },
  { name: 'an unknown phase is a bad response', response: { ok: true, phase: 'calling' }, expected: null },
  { name: 'a call without media is a bad response', response: { ok: true, phase: 'active', kind: 'direct' }, expected: null },
] as const;

export const CALL_ACTION_CODE_CASES = [
  { code: 'uia_call_not_ringing', expected: 'call_not_ringing' },
  { code: 'uia_call_not_active', expected: 'call_not_active' },
  { code: 'uia_call_action_unavailable', expected: 'call_action_unavailable' },
  { code: 'uia_call_unsupported', expected: 'call_watch_unavailable' },
  { code: 'uia_call_answer_timeout', expected: 'call_action_failed' },
  { code: 'uia_client_timeout', expected: 'call_action_failed' },
] as const;
