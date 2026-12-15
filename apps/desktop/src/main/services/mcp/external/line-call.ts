import { LINE_CALL_ACTION_TOOL_NAMES, LINE_CALL_TOOL_NAMES, type LineCallToolName } from '@line-agent/contracts';
import { McpDomainError } from '@line-agent/database';
import type { LineCallTools } from '../../agent-line-call/index.js';
import { callToolRespond } from '../tools/official-line-call.js';
import type { ExternalToolHandler } from './types.js';

interface CallResources { call: LineCallTools }

/**
 * The four Agent account call tools for the token-less local client and for an ACP bot whose token includes the tool.
 * The answer waits for the worker (up to 15 s), so the action tools release the request slot first.
 */
export const externalLineCallHandler: ExternalToolHandler<CallResources, null> = {
  names: LINE_CALL_TOOL_NAMES,
  prepare(deps) {
    const call = deps.options.lineCall;
    if (!call) throw new McpDomainError('SCOPE_DENIED', 'The Agent account call tools are unavailable.');
    return { call };
  },
  stageOptions: () => ({}),
  async stage() { return { data: null, resultCount: 1 }; },
  async run(_deps, ctx, { call }) {
    const name = ctx.toolName as LineCallToolName;
    if ((LINE_CALL_ACTION_TOOL_NAMES as readonly string[]).includes(name)) ctx.releaseRequestSlot();
    const output = await call.call(name, ctx.rawArgs, ctx.signal, { principalId: ctx.caller?.principalId ?? `local-client:${ctx.requestId}` });
    return { kind: 'result', data: output, isError: callToolRespond(output).isError === true };
  },
};
