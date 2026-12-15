import {
  OFFICIAL_LINE_CALL_ACTION_TOOL_NAMES, OFFICIAL_LINE_CALL_TOOL_NAMES, type OfficialLineCallToolName,
} from '@line-agent/contracts';
import { McpDomainError } from '@line-agent/database';
import type { OfficialLineCallTools } from '../../official-line-call/index.js';
import { callToolRespond } from '../tools/official-line-call.js';
import type { ExternalToolHandler } from './types.js';

interface CallResources { call: OfficialLineCallTools }

/**
 * The six official LINE call tools for the token-less local client (principal `local-client:<requestId>`) and for an ACP bot whose token includes
 * the tool (principal `acp_bot:<bot id>`). executeLocalClientRead authorizes and audits the call; the transaction commits before run().
 * The four action tools wait for a UIA action in LINE (up to 30 s, then up to 8 s for a refresh), so they release the request slot first.
 */
export const externalOfficialLineCallHandler: ExternalToolHandler<CallResources, null> = {
  names: OFFICIAL_LINE_CALL_TOOL_NAMES,
  prepare(deps) {
    const call = deps.options.officialLineCall;
    if (!call) throw new McpDomainError('SCOPE_DENIED', 'The official LINE call tools are unavailable.');
    return { call };
  },
  stageOptions: () => ({}),
  async stage() { return { data: null, resultCount: 1 }; },
  async run(_deps, ctx, { call }) {
    const name = ctx.toolName as OfficialLineCallToolName;
    if ((OFFICIAL_LINE_CALL_ACTION_TOOL_NAMES as readonly string[]).includes(name)) ctx.releaseRequestSlot();
    const output = await call.call(name, ctx.rawArgs, ctx.signal, { principalId: ctx.caller?.principalId ?? `local-client:${ctx.requestId}` });
    return { kind: 'result', data: output, isError: callToolRespond(output).isError === true };
  },
};
