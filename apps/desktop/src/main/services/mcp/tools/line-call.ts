import { LINE_CALL_TOOL_NAMES, type LineCallToolName, type McpInternalToolName } from '@line-agent/contracts';
import { McpDomainError } from '@line-agent/database';
import type { LineCallTools } from '../../agent-line-call/index.js';
import type { InternalStagedToolHandler } from './types.js';
import { callToolRespond } from './official-line-call.js';

interface CallResources { call: LineCallTools }

/**
 * The four Agent account call tools for an internal job. The same staged rules as the official LINE call tools: the desktop operator and the
 * Primary Admin only, the service runs after the commit, and finalCheck is false (an answered call cannot be undone).
 */
export const lineCallHandler: InternalStagedToolHandler<CallResources, { principalId: string }> = {
  kind: 'staged',
  names: LINE_CALL_TOOL_NAMES,
  finalCheck: () => false,
  prepare(deps) {
    const call = deps.options.lineCall;
    if (!call) throw new McpDomainError('SCOPE_DENIED', 'The Agent account call tools are unavailable.');
    return { ok: true, resources: { call } };
  },
  stageInput: (call) => ({ toolName: call.name as McpInternalToolName }),
  async stage(_deps, _call, _resources, tx) { return { data: { principalId: tx.principalId }, resultCount: 1 }; },
  async run(_deps, call, { call: service }, staged) {
    return service.call(call.name as LineCallToolName, call.rawArgs, call.signal, { principalId: staged.principalId });
  },
  respond: (_name, output) => callToolRespond(output),
};
