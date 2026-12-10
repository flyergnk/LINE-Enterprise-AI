import { describe, expect, it, vi } from 'vitest';
import { HERMES_TOOL_POLICY_INVALID_CODES } from '../../services/hermes-tool-policy.js';
import type { UserToolsDispatchDeps } from './user-tools.js';
import { USER_TOOL_POLICY_MID_INVALID_CODE, handleUserToolsRequest, userToolsetsInvalidReason } from './user-tools.js';

// Stage 7b: the per-user Hermes tool whitelist admin IPC branches, without a database. The registry rows are
// admin-controlled content: the handler validates the MID and every name before any write and returns a fixed
// domain error instead, so an unusable list can never reach the per-user Hermes tool arguments.

const firstSeen = new Date('2026-12-01T00:00:00.000Z');

function row(mid: string, displayName: string | null, toolsets: unknown, updatedAt: string) {
  return { mid, displayName, toolsets, firstSeen, updatedAt: new Date(updatedAt) };
}

function makeDeps(rows: ReturnType<typeof row>[] = []) {
  const store = rows.map((item) => ({ ...item }));
  const writes: Array<[string, string[]]> = [];
  const deletes: string[] = [];
  const userToolPolicies = {
    listUserToolPolicies: vi.fn(async () => store.map((item) => ({ ...item }))),
    setUserToolPolicy: vi.fn(async (mid: string, toolsets: readonly string[]) => {
      writes.push([mid, [...toolsets]]);
      const existing = store.find((item) => item.mid === mid);
      if (existing) { existing.toolsets = [...toolsets]; existing.updatedAt = new Date(); }
      else store.push({ mid, displayName: null, toolsets: [...toolsets], firstSeen: new Date(), updatedAt: new Date() });
    }),
    deleteUserToolPolicy: vi.fn(async (mid: string) => {
      deletes.push(mid);
      const index = store.findIndex((item) => item.mid === mid);
      if (index >= 0) store.splice(index, 1);
      return index >= 0;
    }),
  };
  const deps: UserToolsDispatchDeps = {
    userToolPolicies: userToolPolicies as unknown as UserToolsDispatchDeps['userToolPolicies'],
    failure: (requestId, code, message) => ({ type: 'error', requestId, ok: false, code, message, retryable: false }),
  };
  return { deps, userToolPolicies, writes, deletes };
}

describe('handleUserToolsRequest: per-user Hermes tool whitelist', () => {
  it('lists the registry newest-first and passes every row through with ISO timestamps', async () => {
    const { deps } = makeDeps([
      row('U1001', 'Alice', ['todo'], '2026-12-02T00:00:00.000Z'),
      row('U1002', null, ['code_execution', 'todo'], '2026-12-03T00:00:00.000Z'),
    ]);
    const result = await handleUserToolsRequest({ type: 'listUserToolPolicies', requestId: 'r-list' }, deps);
    expect(result).toMatchObject({
      type: 'listUserToolPolicies', ok: true,
      policies: [
        { mid: 'U1002', displayName: null, toolsets: ['code_execution', 'todo'], firstSeen: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-03T00:00:00.000Z' },
        { mid: 'U1001', displayName: 'Alice', toolsets: ['todo'], updatedAt: '2026-12-02T00:00:00.000Z' },
      ],
    });
    const policies = (result as { policies: Array<Record<string, unknown>> }).policies;
    expect('invalid' in policies[0]!).toBe(false);
    expect('invalid' in policies[1]!).toBe(false);
  });

  it('marks an unusable stored row with a fixed reason code instead of the content', async () => {
    const { deps } = makeDeps([row('U2001', null, ['Bad Name'], '2026-12-03T00:00:00.000Z')]);
    const result = await handleUserToolsRequest({ type: 'listUserToolPolicies', requestId: 'r-invalid' }, deps);
    expect(result).toMatchObject({ type: 'listUserToolPolicies', ok: true, policies: [{ mid: 'U2001', toolsets: ['Bad Name'], invalid: 'name' }] });
    expect(userToolsetsInvalidReason('not-an-array')).toBe('shape');
    expect(userToolsetsInvalidReason([])).toBe('empty');
    expect(userToolsetsInvalidReason(Array.from({ length: 25 }, (_, index) => `tool-${index}`))).toBe('limit');
    expect(userToolsetsInvalidReason(['web'])).toBeUndefined();
  });

  it('writes a valid list for one user and echoes the stored MID', async () => {
    const { deps, userToolPolicies, writes } = makeDeps();
    const saved = await handleUserToolsRequest({ type: 'setUserToolPolicyForUser', requestId: 'r-set', mid: ' U1001 ', toolsets: ['web', 'search'] }, deps);
    expect(saved).toMatchObject({ type: 'setUserToolPolicyForUser', ok: true, mid: 'U1001', toolsets: ['web', 'search'] });
    expect(writes).toEqual([['U1001', ['web', 'search']]]);
    expect(userToolPolicies.setUserToolPolicy).toHaveBeenCalledTimes(1);
  });

  it('refuses a bad name with a domain error and never writes', async () => {
    const { deps, userToolPolicies, writes } = makeDeps();
    const result = await handleUserToolsRequest({ type: 'setUserToolPolicyForUser', requestId: 'r-bad', mid: 'U1001', toolsets: ['Bad Name'] }, deps);
    expect(result).toMatchObject({ type: 'error', ok: false, code: HERMES_TOOL_POLICY_INVALID_CODES.name });
    expect(userToolPolicies.setUserToolPolicy).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it('refuses an empty list and a list over the limit with domain errors and never writes', async () => {
    const { deps, userToolPolicies } = makeDeps();
    const empty = await handleUserToolsRequest({ type: 'setUserToolPolicyForUser', requestId: 'r-empty', mid: 'U1001', toolsets: [] }, deps);
    expect(empty).toMatchObject({ type: 'error', ok: false, code: HERMES_TOOL_POLICY_INVALID_CODES.empty });
    const limit = await handleUserToolsRequest({
      type: 'setUserToolPolicyForUser', requestId: 'r-limit', mid: 'U1001',
      toolsets: Array.from({ length: 25 }, (_, index) => `tool-${index}`),
    }, deps);
    expect(limit).toMatchObject({ type: 'error', ok: false, code: HERMES_TOOL_POLICY_INVALID_CODES.limit });
    expect(userToolPolicies.setUserToolPolicy).not.toHaveBeenCalled();
  });

  it('refuses an empty or over-long MID with a domain error and never writes', async () => {
    const { deps, userToolPolicies, writes } = makeDeps();
    for (const mid of ['', '   ', 'x'.repeat(513)]) {
      const result = await handleUserToolsRequest({ type: 'setUserToolPolicyForUser', requestId: 'r-mid', mid, toolsets: ['web'] }, deps);
      expect(result).toMatchObject({ type: 'error', ok: false, code: USER_TOOL_POLICY_MID_INVALID_CODE });
      const deleted = await handleUserToolsRequest({ type: 'deleteUserToolPolicyForUser', requestId: 'r-mid', mid }, deps);
      expect(deleted).toMatchObject({ type: 'error', ok: false, code: USER_TOOL_POLICY_MID_INVALID_CODE });
    }
    expect(userToolPolicies.setUserToolPolicy).not.toHaveBeenCalled();
    expect(userToolPolicies.deleteUserToolPolicy).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it('deletes one row and reports whether a row was removed', async () => {
    const { deps, userToolPolicies, deletes } = makeDeps([row('U1001', 'Alice', ['todo'], '2026-12-02T00:00:00.000Z')]);
    const removed = await handleUserToolsRequest({ type: 'deleteUserToolPolicyForUser', requestId: 'r-del', mid: 'U1001' }, deps);
    expect(removed).toMatchObject({ type: 'deleteUserToolPolicyForUser', ok: true, mid: 'U1001', removed: true });
    const missing = await handleUserToolsRequest({ type: 'deleteUserToolPolicyForUser', requestId: 'r-del2', mid: 'U9999' }, deps);
    expect(missing).toMatchObject({ type: 'deleteUserToolPolicyForUser', ok: true, mid: 'U9999', removed: false });
    expect(deletes).toEqual(['U1001', 'U9999']);
    expect(userToolPolicies.deleteUserToolPolicy).toHaveBeenCalledTimes(2);
  });
});