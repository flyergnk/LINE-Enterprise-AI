// Fixture of call-policy.test.ts: the DECIDE_CALL_CASES of the LineBridge fixture call-tools-data.ts (fake data only).
import type { CallPermissionDecision, CallPermissionInput } from '../call-policy.js';

export const DECIDE_CALL_CASES: { name: string; input: CallPermissionInput; expected: CallPermissionDecision }[] = [
  { name: 'answer with the switch on', input: { action: 'answer', chat: { level: 'read', callAnswer: true }, accountVerified: true,
    agent: 'registered' }, expected: { allowed: true } },
  { name: 'answer with the switch off', input: { action: 'answer', chat: { level: 'auto', callAnswer: false }, accountVerified: true,
    agent: 'registered' }, expected: { allowed: false, code: 'permission_call_answer_off' } },
  { name: 'hidden chat', input: { action: 'hang_up', chat: { level: 'hidden', callAnswer: true }, accountVerified: true, agent: 'registered' },
    expected: { allowed: false, code: 'permission_hidden' } },
  { name: 'decline needs no switch and no registration', input: { action: 'decline', chat: { level: 'read', callAnswer: false },
    accountVerified: false, agent: 'none' }, expected: { allowed: true } },
  { name: 'unknown chat cannot be answered', input: { action: 'answer', chat: null, accountVerified: true, agent: 'registered' },
    expected: { allowed: false, code: 'permission_call_chat_unknown' } },
  { name: 'unknown chat can be hung up', input: { action: 'hang_up', chat: null, accountVerified: true, agent: 'none' },
    expected: { allowed: true } },
  { name: 'stream needs a verified account', input: { action: 'open_stream', chat: { level: 'read', callAnswer: true }, accountVerified: false,
    agent: 'registered' }, expected: { allowed: false, code: 'permission_account_unverified' } },
  { name: 'answer needs a registered agent', input: { action: 'answer', chat: { level: 'read', callAnswer: true }, accountVerified: true,
    agent: 'none' }, expected: { allowed: false, code: 'permission_agent_not_registered' } },
  { name: 'an invalid token cannot turn the camera on', input: { action: 'set_camera', chat: { level: 'read', callAnswer: true },
    accountVerified: true, agent: 'invalid' }, expected: { allowed: false, code: 'permission_agent_token_invalid' } },
  { name: 'a token of another LINE account cannot open the stream', input: { action: 'open_stream',
    chat: { level: 'read', callAnswer: true }, accountVerified: true, agent: 'other_account' },
    expected: { allowed: false, code: 'permission_agent_other_account' } },
];
