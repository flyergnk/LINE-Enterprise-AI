import { OFFICIAL_LINE_CALL_TOOL_NAMES, type McpInternalToolName, type OfficialLineCallToolName } from '@line-agent/contracts';
import { McpDomainError } from '@line-agent/database';
import type { OfficialLineCallTools } from '../../official-line-call/index.js';
import type { InternalStagedToolHandler } from './types.js';

/** The JSON-RPC result of one call tool output. A `{ error: { code } }` output is an error result. */
export function callToolRespond(output: unknown): Record<string, unknown> {
  const value = output as Record<string, unknown>;
  return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, isError: 'error' in value };
}

interface CallResources { call: OfficialLineCallTools }

/**
 * The six official LINE call tools for an internal job. Staged like the official LINE control tools: the principal is re-resolved and audited
 * in the short authorization transaction (the desktop operator and the Primary Admin only; anything else gets SCOPE_DENIED and an AUTH_REJECTED
 * audit row). The service runs after the commit, so it holds no transaction and no request slot. The service checks the arguments and the call
 * state, and makes the permission decision. Its McpDomainError (PERMISSION_DENIED, INVALID_INPUT) goes to the JSON-RPC layer.
 * finalCheck is false: an answered call cannot be undone, so the result must reach the caller.
 */
export const officialLineCallHandler: InternalStagedToolHandler<CallResources, { principalId: string }> = {
  kind: 'staged',
  names: OFFICIAL_LINE_CALL_TOOL_NAMES,
  finalCheck: () => false,
  prepare(deps) {
    const call = deps.options.officialLineCall;
    if (!call) throw new McpDomainError('SCOPE_DENIED', 'The official LINE call tools are unavailable.');
    return { ok: true, resources: { call } };
  },
  stageInput: (call) => ({ toolName: call.name as McpInternalToolName }),
  async stage(_deps, _call, _resources, tx) { return { data: { principalId: tx.principalId }, resultCount: 1 }; },
  async run(_deps, call, { call: service }, staged) {
    return service.call(call.name as OfficialLineCallToolName, call.rawArgs, call.signal, { principalId: staged.principalId });
  },
  respond: (_name, output) => callToolRespond(output),
};
