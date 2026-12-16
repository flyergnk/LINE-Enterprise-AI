import type { AgentLineCallSettingsDto, IpcRequest, IpcResult } from '@line-agent/contracts';
import type { AccountRepository, OfficialLineCallRepository } from '@line-agent/database';

const AGENT_LINE_CALL_REQUEST_TYPE_LIST = [
  'agentLineCallGetSettings', 'agentLineCallSetEnabled', 'agentLineCallSetGreeting',
] as const;

/** The request types that the Agent account call settings handler serves. */
export const AGENT_LINE_CALL_REQUEST_TYPES: ReadonlySet<string> = new Set<string>(AGENT_LINE_CALL_REQUEST_TYPE_LIST);

export type AgentLineCallRequest = Extract<IpcRequest, { type: typeof AGENT_LINE_CALL_REQUEST_TYPE_LIST[number] }>;

export function isAgentLineCallRequest(request: IpcRequest): request is AgentLineCallRequest {
  return AGENT_LINE_CALL_REQUEST_TYPES.has(request.type);
}

/** The values that the handler reads. */
export interface AgentLineCallDispatchDeps {
  calls: Pick<OfficialLineCallRepository, 'isAgentCallEnabled' | 'setAgentCallEnabled' | 'getAgentCallGreeting' | 'setAgentCallGreeting'>;
  accounts: Pick<AccountRepository, 'getAccount'>;
  /** A getter: the wiring exists only in a build with the worker call gateway. Null: the feature never starts, the stored value still changes. */
  wiring: () => { apply(on: boolean): Promise<void>; readonly running: boolean; readonly lastError: string | null; readonly starting: boolean; refreshWarm?(): void } | null;
  failure: (requestId: string, code: string, message: string) => IpcResult;
}

/**
 * The settings as stored now, with the run state of the call service. Every write result is this read, so the page shows what the database holds.
 * A switch that is on while the service does not run shows the real code (`applyError`); without a wiring that code is `agent_line_call_unavailable`.
 */
async function readSettings(deps: AgentLineCallDispatchDeps): Promise<AgentLineCallSettingsDto> {
  const { calls } = deps;
  const [enabled, greeting] = await Promise.all([calls.isAgentCallEnabled(), calls.getAgentCallGreeting()]);
  const wiring = deps.wiring();
  const running = wiring?.running === true;
  const starting = wiring?.starting === true;
  // While a change is pending, the error of the earlier change is not final: no error is reported.
  const applyError = !enabled || running || starting ? null : wiring ? (wiring.lastError ?? 'agent_line_call_unavailable') : 'agent_line_call_unavailable';
  return { enabled, greeting, running, starting, applyError };
}

/**
 * Serve one Agent account call settings request (renderer IPC only). Only an Agent account (product role AGENT) is accepted.
 * A switch change applies at once through the wiring. A write result holds the settings that were read again after the write.
 * The call answer is not a setting here: it is the permission `call.answer` of the Agent permission whitelist.
 */
export async function handleAgentLineCallRequest(request: AgentLineCallRequest, deps: AgentLineCallDispatchDeps): Promise<IpcResult> {
  const { calls, accounts, failure } = deps;
  const requestId = request.requestId;
  if ((await accounts.getAccount(request.accountId))?.productRole !== 'AGENT') {
    return failure(requestId, 'NOT_AGENT_ACCOUNT', 'NOT_AGENT_ACCOUNT');
  }
  if (request.type === 'agentLineCallGetSettings') {
    return { type: request.type, requestId, ok: true, ...await readSettings(deps) };
  }
  if (request.type === 'agentLineCallSetEnabled') {
    await calls.setAgentCallEnabled(request.enabled);
    // `apply` reads the stored value, starts or stops the feature, and reports its own failure to the audit. It does not throw.
    await deps.wiring()?.apply(request.enabled);
    return { type: request.type, requestId, ok: true, ...await readSettings(deps) };
  }
  await calls.setAgentCallGreeting(request.greeting);
  // The greeting is part of the system prompt of the warm call process: it starts again with the new text.
  try { deps.wiring()?.refreshWarm?.(); } catch { /* the warm process is an optimization */ }
  return { type: request.type, requestId, ok: true, ...await readSettings(deps) };
}
