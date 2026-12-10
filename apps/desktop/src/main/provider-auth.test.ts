import {describe, expect, it, vi} from 'vitest';
import type {AgentProvider} from '@line-agent/contracts';
import {probeInitialProviderAuth} from './provider-auth.js';

describe('initial Agent provider status probe', () => {
  it('checks the official CLIs and the Hermes profile without opening a login flow', async () => {
    const getAuthStatus = vi.fn(async (provider: AgentProvider) => provider === 'codex'
      ? {status: 'authenticated' as const}
      : provider === 'claude'
        ? {status: 'logged_out' as const}
        : {status: 'logged_out' as const, detail: 'The dedicated Hermes profile is missing.'});
    const observed: unknown[] = [];

    await probeInitialProviderAuth({getAuthStatus, report: status => observed.push(status)});

    expect(getAuthStatus).toHaveBeenCalledTimes(3);
    expect(getAuthStatus).toHaveBeenCalledWith('codex');
    expect(getAuthStatus).toHaveBeenCalledWith('claude');
    expect(getAuthStatus).toHaveBeenCalledWith('hermes');
    expect(observed).toEqual([
      {provider:'codex',status:'logged_in',detail:null},
      {provider:'claude',status:'logged_out',detail:null},
      {provider:'hermes',status:'logged_out',detail:'The dedicated Hermes profile is missing.'},
    ]);
  });

  it('reports an error status when one provider probe fails without affecting the others', async () => {
    const observed: unknown[] = [];

    await probeInitialProviderAuth({
      getAuthStatus: async provider => { if (provider === 'hermes') throw new Error('profile unreadable'); return {status: 'authenticated' as const}; },
      report: status => observed.push(status),
    });

    expect(observed).toHaveLength(3);
    expect(observed).toContainEqual({provider:'hermes',status:'error',detail:'Unable to inspect the official CLI login status.'});
    expect(observed).toContainEqual({provider:'codex',status:'logged_in',detail:null});
  });
});
