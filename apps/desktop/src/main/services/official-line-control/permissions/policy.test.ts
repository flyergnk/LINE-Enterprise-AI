// Permission decision: given level, action, chat type and stop switch, assert the decision (fake data only).
// Ported from LineBridge permissions-policy.test.ts, delete-message.test.ts (delete decision) and dashboard-status.test.ts (send recheck);
// the cases of the removed features are not here.
import { describe, expect, it } from 'vitest';
import { FAKE_GROUP } from '../test-fixtures/permissions.js';
import {
  CHAT_TYPE_LEVEL_CASE, DELETE_NO_CONFIG_CASE, DELETE_PERMISSION_CASES, DELETE_POLICY, FAKE_SEND_NOT_STOPPED, FAKE_UNSET_LEVEL, LEVEL_TABLE,
  SEND_RECHECK_INITIAL, SEND_RECHECK_LEVELS, SEND_RECHECK_STEPS, SEND_STOPPED_CASE, TARGET_FROM_ARGUMENTS_CASES, UNSET_EQUALS_READ_CASE,
  UNSET_LEVEL_CASES, type RecheckCase,
} from '../test-fixtures/permissions-policy-data.js';
import { createSendRecheck, decidePermission, targetFromArguments, type PermissionAction, type PermissionStore } from './policy.js';
import type { OfficialLineLevel } from '../types.js';

const POLICY = {};
/** The default level of the settings in these cases: read (the level of a chat that was never set). */
const DEFAULT_LEVEL: OfficialLineLevel = 'read';

function decide(level: OfficialLineLevel | null, action: PermissionAction, sendStopped = FAKE_SEND_NOT_STOPPED, chatType = FAKE_GROUP.chatType) {
  return decidePermission({ level, defaultLevel: DEFAULT_LEVEL, action, chatType, sendStopped }, POLICY);
}

describe('decidePermission (level table)', () => {
  it('treats a chat that was never set as read', () => {
    for (const [action, expected] of UNSET_LEVEL_CASES) expect(decide(FAKE_UNSET_LEVEL, action)).toEqual(expected);
    const { unsetLevel, readLevel, action } = UNSET_EQUALS_READ_CASE;
    expect(decide(unsetLevel, action)).toEqual(decide(readLevel, action));
  });

  it('follows the level table', () => {
    for (const [level, action, expected] of LEVEL_TABLE) expect(decide(level, action)).toEqual(expected);
  });

  it('denies every send while the global stop switch is on, but still allows find', () => {
    for (const level of SEND_STOPPED_CASE.levels) {
      expect(decide(level, SEND_STOPPED_CASE.sendAction, SEND_STOPPED_CASE.stopped)).toEqual(SEND_STOPPED_CASE.expectedSend);
      expect(decide(level, SEND_STOPPED_CASE.findAction, SEND_STOPPED_CASE.stopped)).toEqual(SEND_STOPPED_CASE.expectedFind);
    }
  });

  it('uses the normal levels for community and thread', () => {
    for (const [level, action, chatType, expected] of CHAT_TYPE_LEVEL_CASE.calls) {
      expect(decide(level, action, FAKE_SEND_NOT_STOPPED, chatType)).toEqual(expected);
    }
  });
});

describe('decidePermission (delete)', () => {
  it.each(DELETE_PERMISSION_CASES)('decides %s %s stopped=%s', (level, chatType, sendStopped, expected) => {
    expect(decidePermission({ level, defaultLevel: DEFAULT_LEVEL, action: 'delete', chatType, sendStopped }, DELETE_POLICY)).toEqual(expected);
  });

  it('denies delete without deletable chat types', () => {
    expect(decidePermission(DELETE_NO_CONFIG_CASE.input, DELETE_NO_CONFIG_CASE.policy)).toEqual(DELETE_NO_CONFIG_CASE.expected);
  });
});

describe('createSendRecheck', () => {
  it('follows the stop switch and the stored levels before each item is sent', async () => {
    const levels = new Map(SEND_RECHECK_LEVELS.map(({ target, level }) => [`${target.accountId}/${target.chatType}/${target.chatId}`, level]));
    let stopped = false;
    const store: PermissionStore = {
      getLevel: (accountId, chatType, chatId) => Promise.resolve(levels.get(`${accountId}/${chatType}/${chatId}`) ?? null),
      getDefaultLevel: () => Promise.resolve(DEFAULT_LEVEL),
      isSendStopped: () => Promise.resolve(stopped),
    };
    const recheck = createSendRecheck(store, {});
    const rechecked = (cases: readonly RecheckCase[]) => Promise.all(cases.map(([target, approved]) => recheck(target, approved)));
    expect(await rechecked(SEND_RECHECK_INITIAL)).toEqual(SEND_RECHECK_INITIAL.map(([, , code]) => code));
    for (const step of SEND_RECHECK_STEPS) {
      stopped = step.stopped;
      expect(await rechecked(step.rechecks)).toEqual(step.rechecks.map(([, , code]) => code));
    }
  });
});

describe('targetFromArguments', () => {
  it('extracts a chat only when accountId, chatType and chatId are all valid', () => {
    for (const [input, expected] of TARGET_FROM_ARGUMENTS_CASES) expect(targetFromArguments(input)).toEqual(expected);
  });
});
