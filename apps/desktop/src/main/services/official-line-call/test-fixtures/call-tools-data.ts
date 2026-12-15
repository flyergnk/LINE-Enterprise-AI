// Fixture of call-tools.test.ts: the CALL_TOOL_CASES and DENIED_CASE of the LineBridge fixture call-tools-data.ts (fake data only).
// Port differences: the tool names have the prefix `official_line_`; the `agent` field of get_call_state is gone.
import type { CallStateView } from '../call-tools.js';

export const RINGING: CallStateView = { phase: 'ringing', callId: 'call-1', chatId: 'uA', title: 'Fake A', chatType: 'direct', media: 'voice', camera: false };
export const ACTIVE: CallStateView = { ...RINGING, phase: 'active' };
export const NONE: CallStateView = { phase: 'none', callId: null, chatId: null, title: null, chatType: null, media: null, camera: null };

export const CALL_TOOL_CASES: { name: string; tool: string; args: Record<string, unknown>; state: CallStateView; error?: string; denied?: string;
  expected: unknown; expectedActs: unknown[] }[] = [
  { name: 'get_call_state returns the state', tool: 'official_line_get_call_state', args: {}, state: RINGING,
    expected: { ...RINGING }, expectedActs: [] },
  { name: 'get_call_state reports a watch error', tool: 'official_line_get_call_state', args: {}, state: NONE, error: 'call_watch_unavailable',
    expected: { error: { code: 'call_watch_unavailable' } }, expectedActs: [] },
  { name: 'answer_call answers the ringing call with the camera off', tool: 'official_line_answer_call', args: { callId: 'call-1' }, state: RINGING,
    expected: { ok: true }, expectedActs: [{ action: 'answer', options: { camera: false } }] },
  { name: 'answer_call with another callId', tool: 'official_line_answer_call', args: { callId: 'call-2' }, state: RINGING,
    expected: { error: { code: 'call_not_found' } }, expectedActs: [] },
  { name: 'answer_call on an active call', tool: 'official_line_answer_call', args: { callId: 'call-1' }, state: ACTIVE,
    expected: { error: { code: 'call_not_ringing' } }, expectedActs: [] },
  { name: 'hang_up on a ringing call', tool: 'official_line_hang_up', args: { callId: 'call-1' }, state: RINGING,
    expected: { error: { code: 'call_not_active' } }, expectedActs: [] },
  { name: 'set_camera turns the camera on', tool: 'official_line_set_camera', args: { callId: 'call-1', on: true }, state: ACTIVE,
    expected: { ok: true }, expectedActs: [{ action: 'set_camera', options: { camera: true } }] },
  { name: 'open_call_stream gives the url and token', tool: 'official_line_open_call_stream', args: { callId: 'call-1' }, state: ACTIVE,
    expected: { url: 'ws://127.0.0.1:38572/call-stream', token: 'fake-token' }, expectedActs: [] },
];

export const DENIED_CASE = { tool: 'official_line_answer_call', args: { callId: 'call-1' }, state: RINGING, denied: 'permission_call_answer_off',
  expected: { code: 'PERMISSION_DENIED', message: 'permission_call_answer_off' } };
