// Call tools with a fake call state and fake actions: asserts input -> output (port of the tool cases of call-tools.test.ts of LineBridge).
import type { OfficialLineCallToolName } from '@line-agent/contracts';
import { McpDomainError } from '@line-agent/database';
import { describe, expect, it } from 'vitest';
import { createCallTools, type CallStateView } from './call-tools.js';
import { CALL_TOOL_CASES, DENIED_CASE } from './test-fixtures/call-tools-data.js';

function tools(state: CallStateView, error: string | null = null, denied: string | null = null) {
  const acts: unknown[] = [];
  const service = createCallTools({
    current: () => ({ state, error }),
    authorize: () => denied,
    act: (action, options) => { acts.push({ action, options }); return Promise.resolve({ ok: true }); },
    openStream: () => ({ url: 'ws://127.0.0.1:38572/call-stream', token: 'fake-token' }),
    log: () => undefined,
  });
  const call = (name: string, args: Record<string, unknown>): Promise<unknown> =>
    service.call(name as OfficialLineCallToolName, args, new AbortController().signal, { principalId: 'internal:ui' });
  return { call, acts };
}

describe('call tools', () => {
  it.each(CALL_TOOL_CASES)('$name', async ({ tool, args, state, error, expected, expectedActs }) => {
    const { call, acts } = tools(state, error ?? null);
    expect({ result: await call(tool, args), acts }).toEqual({ result: expected, acts: expectedActs });
  });

  it('throws PERMISSION_DENIED when the chat may not be answered', async () => {
    const { call, acts } = tools(DENIED_CASE.state, null, DENIED_CASE.denied);
    const error = await call(DENIED_CASE.tool, DENIED_CASE.args).catch((e: unknown) => e);
    expect({ error: error instanceof McpDomainError ? { code: error.code, message: error.message } : error, acts })
      .toEqual({ error: DENIED_CASE.expected, acts: [] });
  });
});
