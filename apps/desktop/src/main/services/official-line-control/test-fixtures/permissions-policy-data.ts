// Fake data of the permission policy test: the decision table and the target inputs. It holds no real user data.
// Ported from LineBridge; the cases of the removed features (read action, unsendable chat types, visibility filter, IPC change check,
// tool guard) are not here.
import type { PermissionAction, PermissionDecision } from '../permissions/policy.js';
import type { ChatTarget, OfficialLineLevel } from '../types.js';
import { FAKE_ACCOUNT_ID, FAKE_COMMUNITY, FAKE_DIRECT, FAKE_GROUP, FAKE_THREAD } from './permissions.js';

const ALLOW = { outcome: 'allow' } as const;
const deny = <C extends string>(code: C) => ({ outcome: 'deny', code }) as const;

/** A chat that was never set: it counts as read. */
export const UNSET_LEVEL_CASES: Array<[PermissionAction, PermissionDecision]> = [
  ['find', ALLOW],
  ['send', deny('official_line_permission_denied')],
];

/** The level table of the spec: level x action -> decision. */
export const LEVEL_TABLE: Array<[OfficialLineLevel, PermissionAction, PermissionDecision]> = [
  ['hidden', 'find', deny('official_line_permission_hidden')],
  ['hidden', 'send', deny('official_line_permission_hidden')],
  ['read', 'find', ALLOW],
  ['read', 'send', deny('official_line_permission_denied')],
  ['confirm', 'find', ALLOW],
  ['confirm', 'send', { outcome: 'needs_approval' }],
  ['auto', 'find', ALLOW],
  ['auto', 'send', ALLOW],
];

/** The stop switch is off (the default of the test helper). */
export const FAKE_SEND_NOT_STOPPED = false;

/** A chat that was never set has the level null. */
export const FAKE_UNSET_LEVEL = null;

/** A chat that was never set (unsetLevel) and a chat at read decide the same for the same action. */
export const UNSET_EQUALS_READ_CASE = { unsetLevel: null, readLevel: 'read', action: 'send' } as const;

/** While the global stop switch is on. */
export const SEND_STOPPED_CASE = {
  levels: ['read', 'confirm', 'auto'] as OfficialLineLevel[],
  stopped: true,
  sendAction: 'send' as PermissionAction,
  findAction: 'find' as PermissionAction,
  expectedSend: deny('official_line_send_stopped'),
  expectedFind: ALLOW,
};

/** Community and thread use the normal levels: [level, action, chat type, expected]. */
export const CHAT_TYPE_LEVEL_CASE = {
  calls: [
    ['auto', 'send', FAKE_COMMUNITY.chatType, ALLOW],
    ['confirm', 'send', FAKE_THREAD.chatType, { outcome: 'needs_approval' }],
    ['auto', 'find', FAKE_THREAD.chatType, ALLOW],
  ] as Array<[OfficialLineLevel, PermissionAction, ChatTarget['chatType'], PermissionDecision]>,
};

/** Delete decision (ported from LineBridge delete-message-data.ts): [level, chat type, stop switch, expected]. */
export const DELETE_POLICY = { deletableChatTypes: ['community'] as const };
export const DELETE_PERMISSION_CASES: Array<[OfficialLineLevel, ChatTarget['chatType'], boolean, PermissionDecision]> = [
  ['auto', 'community', false, ALLOW],
  ['confirm', 'community', false, { outcome: 'needs_approval' }],
  ['read', 'community', false, deny('official_line_permission_denied')],
  ['hidden', 'community', false, deny('official_line_permission_hidden')],
  ['auto', 'community', true, deny('official_line_send_stopped')],
  ['auto', 'group', false, deny('official_line_permission_chat_type_not_deletable')],
  ['auto', 'direct', false, deny('official_line_permission_chat_type_not_deletable')],
  ['auto', 'thread', false, deny('official_line_permission_chat_type_not_deletable')],
];
/** Without deletableChatTypes a community cannot take a delete either. */
export const DELETE_NO_CONFIG_CASE = {
  input: { level: 'auto', defaultLevel: 'read', action: 'delete', chatType: 'community', sendStopped: false } as const,
  policy: {},
  expected: deny('official_line_permission_chat_type_not_deletable'),
};

/** Send recheck (ported from LineBridge dashboard-status test): stored levels, then the stop switch changes. */
export const SEND_RECHECK_LEVELS = [
  { target: FAKE_GROUP, level: 'auto' as OfficialLineLevel },
  { target: FAKE_DIRECT, level: 'confirm' as OfficialLineLevel },
];
/** [target, approved, expected code (null = can be sent)]. */
export type RecheckCase = [ChatTarget, boolean, string | null];
export const SEND_RECHECK_INITIAL: RecheckCase[] = [[FAKE_GROUP, false, null]];
export const SEND_RECHECK_STEPS: Array<{ stopped: boolean; rechecks: RecheckCase[] }> = [
  { stopped: true, rechecks: [
    [FAKE_GROUP, false, 'official_line_send_stopped'],
    [FAKE_DIRECT, true, 'official_line_send_stopped'],
  ] },
  { stopped: false, rechecks: [[FAKE_GROUP, false, null]] },
];

/** targetFromArguments: input and expected result. */
export const TARGET_FROM_ARGUMENTS_CASES: Array<[Record<string, unknown>, { accountId: string; chatType: string; chatId: string } | null]> = [
  [{ accountId: FAKE_ACCOUNT_ID, chatType: 'group', chatId: 'c1', extra: 1 }, { accountId: FAKE_ACCOUNT_ID, chatType: 'group', chatId: 'c1' }],
  [{ accountId: FAKE_ACCOUNT_ID, chatId: 'c1' }, null],
  [{ accountId: FAKE_ACCOUNT_ID, chatType: 'square', chatId: 'c1' }, null],
  [{ accountId: FAKE_ACCOUNT_ID, chatType: 'group', chatId: '' }, null],
  [{ chatType: 'group', chatId: 'c1' }, null],
];
