import { describe, expect, it, vi } from 'vitest';
import { HERMES_DEFAULT_TOOLSETS, HERMES_TOOL_POLICY_INVALID_CODES } from '../../services/hermes-tool-policy.js';
import type { SettingsDispatchDeps } from './settings.js';
import { handleSettingsRequest } from './settings.js';

// Stage 6b: the Hermes tool whitelist IPC branches of the settings handler, without a database. The stored row is
// admin-controlled content: the handler validates every write against the contracts pattern and the count limit and
// returns a fixed domain error instead of writing, so an unusable list can never reach the Hermes tool arguments.

const storedRow = { toolsets: ['terminal', 'file'] };

function makeDeps(overrides: { stored?: unknown } = {}) {
  const writes: string[][] = [];
  const settings = {
    getAppSetting: vi.fn(async () => ('stored' in overrides ? overrides.stored : storedRow)),
    setAppSetting: vi.fn(async () => undefined),
    getConversationSettings: vi.fn(async () => ({})),
    setConversationSettings: vi.fn(async () => undefined),
    getLineLegyEncrypted: vi.fn(async () => false),
    setLineLegyEncrypted: vi.fn(async () => undefined),
    getLineSquareReceive: vi.fn(async () => false),
    setLineSquareReceive: vi.fn(async () => undefined),
    setAgentResidentLimits: vi.fn(async () => undefined),
    setHermesToolPolicy: vi.fn(async (toolsets: string[]) => { writes.push(toolsets); }),
  };
  const runtime = new Map<string, unknown>();
  const deps: SettingsDispatchDeps = {
    publishSnapshot: (() => ({ read: async () => ({}) })) as unknown as SettingsDispatchDeps['publishSnapshot'],
    runtimeSettings: {
      get: <K extends string>(key: K) => runtime.get(key) as never,
      set: <K extends string>(key: K, value: unknown) => { runtime.set(key, value); },
    },
    settings: settings as unknown as SettingsDispatchDeps['settings'],
    jevSettings: undefined,
    attachmentService: () => ({ setAutomaticAttemptLimit: () => undefined }),
    agentService: () => ({ setStatusRotationIntervalSeconds: () => undefined }),
    options: { agent: {} },
    failure: (requestId, code, message) => ({ type: 'error', requestId, ok: false, code, message, retryable: false }),
  };
  return { deps, settings, writes };
}

describe('handleSettingsRequest: Hermes tool whitelist', () => {
  it('writes a valid list and reads the effective list back', async () => {
    const { deps, settings, writes } = makeDeps();
    const saved = await handleSettingsRequest({ type: 'setHermesToolPolicy', requestId: 'r-set', toolsets: ['terminal', 'file'] }, deps);
    expect(saved).toMatchObject({ type: 'setHermesToolPolicy', ok: true, stored: { toolsets: ['terminal', 'file'] }, effective: ['terminal', 'file'] });
    expect(writes).toEqual([['terminal', 'file']]);
    expect(settings.setHermesToolPolicy).toHaveBeenCalledTimes(1);

    const read = await handleSettingsRequest({ type: 'getHermesToolPolicy', requestId: 'r-get' }, deps);
    expect(read).toMatchObject({ type: 'getHermesToolPolicy', ok: true, stored: { toolsets: ['terminal', 'file'] }, effective: ['terminal', 'file'] });
    expect('invalid' in (read as object)).toBe(false);
    expect(settings.getAppSetting).toHaveBeenCalledWith('hermes_tool_policy');
  });

  it('refuses a bad name with a domain error and never writes', async () => {
    const { deps, settings, writes } = makeDeps();
    const result = await handleSettingsRequest({ type: 'setHermesToolPolicy', requestId: 'r-bad', toolsets: ['Bad Name'] }, deps);
    expect(result).toMatchObject({ type: 'error', ok: false, code: HERMES_TOOL_POLICY_INVALID_CODES.name });
    expect(settings.setHermesToolPolicy).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it('refuses an empty list with a domain error and never writes', async () => {
    const { deps, settings, writes } = makeDeps();
    const result = await handleSettingsRequest({ type: 'setHermesToolPolicy', requestId: 'r-empty', toolsets: [] }, deps);
    expect(result).toMatchObject({ type: 'error', ok: false, code: HERMES_TOOL_POLICY_INVALID_CODES.empty });
    expect(settings.setHermesToolPolicy).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it('refuses a list over the limit with a domain error and never writes', async () => {
    const { deps, settings } = makeDeps();
    const result = await handleSettingsRequest({
      type: 'setHermesToolPolicy', requestId: 'r-limit',
      toolsets: Array.from({ length: 25 }, (_, index) => `tool-${index}`),
    }, deps);
    expect(result).toMatchObject({ type: 'error', ok: false, code: HERMES_TOOL_POLICY_INVALID_CODES.limit });
    expect(settings.setHermesToolPolicy).not.toHaveBeenCalled();
  });

  it('reads an unusable stored row as the built-in defaults with a fixed reason code', async () => {
    const { deps } = makeDeps({ stored: { toolsets: ['Bad Name'] } });
    const read = await handleSettingsRequest({ type: 'getHermesToolPolicy', requestId: 'r-invalid' }, deps);
    expect(read).toMatchObject({
      type: 'getHermesToolPolicy', ok: true, stored: { toolsets: ['Bad Name'] },
      effective: [...HERMES_DEFAULT_TOOLSETS], invalid: 'name',
    });
  });

  it('reads a missing stored row as the built-in defaults', async () => {
    const { deps } = makeDeps({ stored: null });
    const read = await handleSettingsRequest({ type: 'getHermesToolPolicy', requestId: 'r-missing' }, deps);
    expect(read).toMatchObject({ type: 'getHermesToolPolicy', ok: true, stored: null, effective: [...HERMES_DEFAULT_TOOLSETS] });
    expect('invalid' in (read as object)).toBe(false);
  });
});