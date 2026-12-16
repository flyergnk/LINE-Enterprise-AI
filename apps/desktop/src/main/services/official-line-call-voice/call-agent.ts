// The Agent turn of the local voice route: one resident Claude process for one call.
// A call that has a call job (an Agent account call, docs/architecture/agent-line-call.md) runs with the tools and the permissions that the
// job gives: the same whitelist and the same tools as a text chat of the caller. A call without a job has no MCP tools and no local tools.
// The process has no resume. It is replaced at the start of the call and killed at the end.
// No text of the call is logged or kept here, and the call writes no event, output or delivery row of the Agent.
import { randomUUID } from 'node:crypto';
import { isClaudeModelAlias, type AgentRunExtensions, type AgentRunRequest, type AgentToolPolicy } from '@line-agent/contracts';
import type { ResidentTurnOptions } from '@line-agent/agent-bridge';
import type { AgentRunner } from '../agent-service.js';
import { withMcpSkill } from '../mcp-skill.js';
import { buildCallInstructions } from './openai-realtime.js';
import type { VoiceTraceKind } from './route-types.js';

/** The marker that ends a reply when the caller wants to end the call. */
export const HANG_UP_MARKER = '[[HANG_UP]]';

/** Default model of the call turns (setting `call_agent_model` missing or `default`). */
export const CALL_AGENT_MODEL = 'haiku';
const TURN_TIMEOUT_MS = 60_000;
const TURN_STALL_MS = 45_000;

/** The model of one call: a Claude alias of the shared list, else the default. The setting is read once at the start of the call. */
export function resolveCallAgentModel(setting: string | null | undefined): string {
  return setting && isClaudeModelAlias(setting) ? setting : CALL_AGENT_MODEL;
}

/** The resident keys of the calls that run now. The relay target and the sub-agent registry of text chats skip them. */
const callResidentKeys = new Map<string, symbol>();
export const isCallResidentKey = (key: string): boolean => callResidentKeys.has(key);

export class CallAgentError extends Error {
  /** `detail`: the fixed kind of a failed CLI result (`subtype:<x>`, `api:<x>`, `d:<x>`), identifier characters only; never message text. */
  constructor(readonly code: string, readonly detail?: string) { super(code); this.name = 'CallAgentError'; }
}

/** The info text of a failed event `detail` (`subtype_<x>` gives `subtype:<x>`, `api_<x>` gives `api:<x>`). Undefined when the detail is not an identifier. */
export function failureInfoOf(detail: string | undefined): string | undefined {
  if (!detail || !/^[a-z_]{1,60}$/.test(detail)) return undefined;
  // At most 40 characters: `n:<turn>:stage:agent:` plus this text stays within the 64 characters of the stage record info.
  if (detail.startsWith('subtype_') && detail.length > 8) return `subtype:${detail.slice(8)}`.slice(0, 40);
  if (detail.startsWith('api_') && detail.length > 4) return `api:${detail.slice(4)}`.slice(0, 40);
  return `d:${detail}`.slice(0, 40);
}

/** A claim on the warm call process (warm-call-agent.ts). */
export interface WarmClaim {
  /** The resident key of the warm process. The call uses it for every turn. */
  key: string;
  /** Resolves (never rejects) when the warm-up turn has ended. The first turn of the call waits for it. */
  settled: Promise<void>;
  /** The call job took over the MCP token of the warm process: the warm job ends. Safe to call more than once. */
  adopted(): void;
}

/** What the call Agent needs from the warm process manager. */
export interface WarmCallPort {
  /** Claims the warm process for a call of the Primary Admin. Null: the caller is not the Primary Admin, or no warm process is starting or ready. */
  claim(identity: { accountId: string; chatId: string }): WarmClaim | null;
  /** A call Agent closed (any caller): a new warm process starts, after `after` (the end of the call job) has settled. */
  callEnded(after?: Promise<unknown>, claim?: WarmClaim | null): void;
}

export interface CallAgent {
  /** Sends one caller utterance. Gives the reply text. Throws CallAgentError. */
  reply(text: string, signal: AbortSignal): Promise<string>;
  /** Kills the process of this call and ends the call job. */
  close(): void;
  /** The greeting was not spoken. It has effect only before the first reply. */
  dropGreeting?(): void;
  /** The call ends on an error: `close` then fails the call job with this code. The first code stays. */
  noteFailure?(code: string): void;
  /**
   * Sets the handler of the reply text of a background sub-agent result (a turn that the CLI starts by itself, not the caller). `n` counts these results.
   * The text still has the hang-up marker. After `close` the handler gets nothing.
   */
  onBackgroundReply?(handler: (text: string, n: number) => void): void;
}

/** The plan of one call job: what the job gives to the Agent of the call. */
export interface CallJobPlan {
  /** The id of the call job: the anchor of the permissions and the tools. */
  jobId: string;
  workspacePath: string;
  /** The tool policy of the job (the same function as a text job). The call turn uses it without change. */
  tools: AgentToolPolicy;
  /** True while the call job has status `running`. A job that was cancelled or finished gives false. */
  isRunning(): Promise<boolean>;
  /** The real code of the last failed bind (registry full, or an error), or null. */
  bindCode(): string | null;
  extensions?: AgentRunExtensions;
  /** The URL of the internal MCP server. */
  mcpEndpoint: string;
  /** The MCP skill text; null when it is unavailable. */
  skill: string | null;
  /** The identity block (the Agent, the administrator and the chat of the caller); null when it is unavailable. */
  identityBlock: string | null;
  /** Binds the call job to the token of the resident process (the same call as the bind of a resident text job). */
  bind(residentKey: string, fresh: boolean): { token: string } | 'rebound' | null;
  /** Ends the job one time and ends the work that belongs to it. It never throws. */
  finish(outcome: { ok: true } | { ok: false; code: string }): Promise<void>;
  /** Forgets the resident key that this job bound: `finish` then leaves the MCP token of that key (another job holds it now). */
  detach?(): void;
}

/** Opens the call job of an Agent account call. Null: the caller has no right to a job, so the call has no tools. */
export interface CallJobProvider {
  open(identity: { accountId: string; chatId: string; callId: string }): Promise<CallJobPlan | null>;
}

export interface CallAgentDeps {
  runner: Pick<AgentRunner, 'runResident' | 'resetResident' | 'onAutonomousReply' | 'onSubagentEvent'>;
  /** The provider of the Agent. Only `claude` can run a call turn. */
  provider(): Promise<string>;
  /** The Claude account source (undefined: the system source). */
  account(): Promise<{ id: string; kind: 'system' | 'managed' } | undefined>;
  /** A folder inside the workspace roots. */
  workspacePath(): Promise<string>;
  /** The call job of the Agent account call. Absent (the official LINE route): the call has no tools. */
  job?: CallJobProvider;
  /** The warm call process (Agent account call, local route). Absent: every call starts its own process. */
  warm?: WarmCallPort;
}

/** The resident key of the call process of one chat. */
export function callResidentKeyOf(accountId: string, chatType: string, chatId: string, sourceId: string): string {
  return JSON.stringify(['claude', ['call', accountId, chatType, chatId], 0, sourceId]);
}

/**
 * The run request of one call turn. The real call and the warm process build their request here, so the Claude arguments (the tool policy,
 * the extensions, the workspace, the source kind) and so the arguments hash are the same for the same job plan.
 */
export function buildCallRequest(input: {
  job: CallJobPlan | null; accountId: string; chatId: string; callId?: string; account: { id: string; kind: 'system' | 'managed' } | undefined;
  workspacePath: string; prompt: string;
}): AgentRunRequest {
  const { job } = input;
  // The tools are exactly those of the plan (the same policy as a text job of the caller). The source is a LINE direct chat of the caller,
  // so the Claude arguments and the hooks equal those of a text job of the same sender in the same chat.
  const tools: AgentToolPolicy = job
    ? job.tools
    : { localTools: false, fileRead: false, fileWrite: false, linkedReadDirs: [], projectDirs: [], workspaceRootDir: null, level: 'read_only',
      webTools: false, interactiveApproval: false, approvalMode: 'none' };
  const source: AgentRunRequest['source'] = job
    ? { type: 'line', accountId: input.accountId, chatType: 'direct', chatId: input.chatId, messageId: `call:${input.callId ?? job.jobId}` }
    : { type: 'ui', requestId: randomUUID() };
  return {
    jobId: randomUUID(), provider: 'claude', source, prompt: input.prompt, workspacePath: input.workspacePath, tools,
    ...(job?.extensions ? { extensions: job.extensions } : {}),
    ...(input.account ? { account: input.account } : {}),
  };
}

/** The system prompt of a call turn for a job plan (or no plan). */
export function buildCallSystemPrompt(persona: string, greeting: string, job: CallJobPlan | null): string {
  return buildCallAgentPrompt(persona, greeting, job ? { skill: job.skill, identityBlock: job.identityBlock, webTools: job.tools.webTools === true } : null);
}

/** The turn options of a call process: the same for the real call and the warm process (so the arguments hash is the same). */
export function buildCallTurn(input: {
  key: string; systemPrompt: string; model: string; job: CallJobPlan | null; bindMcp: ResidentTurnOptions['bindMcp'];
  onToolResult?: ResidentTurnOptions['onToolResult'];
}): ResidentTurnOptions {
  return {
    key: input.key, systemPrompt: input.systemPrompt, model: input.model,
    mcpEndpoint: input.job ? input.job.mcpEndpoint : null,
    bindMcp: input.bindMcp, timeoutMs: TURN_TIMEOUT_MS, stallMs: TURN_STALL_MS, pinned: true,
    // The call text must not be saved in a transcript file of the CLI.
    persist: false,
    // The CLI of a call loads all tools at start (no ToolSearch round trip). A failed result carries its fixed kind.
    loadAllTools: true, failureDetail: true,
    ...(input.onToolResult ? { onToolResult: input.onToolResult } : {}),
  };
}

export interface CallAgentIdentity {
  accountId: string;
  chatType: string;
  chatId: string;
  /** The id of the call. */
  callId?: string;
}

/** What the prompt of a call with tools adds: the MCP skill and the identity block of the call job. */
export interface CallAgentToolsPrompt { skill: string | null; identityBlock: string | null; /** The job tool policy `webTools`. */ webTools?: boolean }

/** The hooks of the voice service into one call Agent. */
export interface CallAgentHooks {
  /** One bounded stage record (a fixed code, a fixed info, never text of the call). `kind` is the group of the per-call limit. */
  trace(code: string, info?: string, kind?: VoiceTraceKind): void;
  /** The setting `call_agent_model` as read at the start of the call: `default` or a Claude alias. */
  model?: string | null;
}

/** The system prompt of a call turn: the call rules, the persona, and the hang-up marker. `tools` is set for a call that has a call job. */
export function buildCallAgentPrompt(persona: string, greeting = '', tools: CallAgentToolsPrompt | null = null): string {
  const said = greeting.trim();
  const body = [
    buildCallInstructions({ persona, language: 'zh-TW' }),
    ...(said ? ['', `Your first words in this call are fixed text that the system speaks to the caller as your first turn: 「${said}」`,
      'Do not say these words again.'] : []),
    ...(tools?.identityBlock ? ['', tools.identityBlock] : []),
    ...(tools ? ['', 'For work that takes longer than one reply (web search, reading data), start a background sub-agent with the Agent tool and run_in_background set to true, tell the caller in one short sentence that you will report back, and do not wait for the result.'] : []),
    ...(tools?.webTools === true ? ['When the caller asks for current or uncertain information, use web search first, then answer.'] : []),
    '',
    tools ? 'The tool hang_up in the rules above does not exist in this call. End the call with the marker below.'
      : 'This call has no tools. Ignore the tool name in the rules above.',
    `When the caller wants to end the call, say goodbye and end the reply with ${HANG_UP_MARKER}.`,
    'Write plain spoken text. Do not use lists, tables or markdown.',
  ].join('\n');
  return tools ? withMcpSkill(tools.skill, body) : body;
}

/** The info of a `voice_agent_tool` record: `<tool>:ok` or `<tool>:err:<code>`. Only characters of the stage record rule. */
export function toolTraceInfo(result: { toolName: string; ok: boolean; code?: string }): string {
  const clean = (value: string): string => value.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 60);
  const name = clean(result.toolName) || 'tool';
  return result.ok ? `${name}:ok` : `${name}:err:${clean(result.code ?? 'tool_error') || 'tool_error'}`;
}

/** Splits a final `[[HANG_UP]]` marker from a reply. */
export function splitHangUp(reply: string): { text: string; hangUp: boolean } {
  const trimmed = reply.trimEnd();
  if (trimmed.endsWith(HANG_UP_MARKER)) return { text: trimmed.slice(0, -HANG_UP_MARKER.length).trim(), hangUp: true };
  return { text: reply.trim(), hangUp: false };
}

/** Creates the Agent of one call. Throws CallAgentError when the provider is not Claude or the runner has no resident support. */
export async function createCallAgent(deps: CallAgentDeps, identity: CallAgentIdentity, persona: string, greeting = '',
  hooks?: CallAgentHooks): Promise<CallAgent> {
  if ((await deps.provider()) !== 'claude') throw new CallAgentError('voice_agent_provider_unsupported');
  const { runner } = deps;
  if (typeof runner.runResident !== 'function') throw new CallAgentError('voice_agent_unavailable');
  const account = await deps.account();
  const defaultWorkspace = await deps.workspacePath();
  // The call job: the permissions and the tools of the call. A failed open ends the start of the call with its own code.
  let job: CallJobPlan | null = null;
  if (deps.job && identity.callId) {
    try { job = await deps.job.open({ accountId: identity.accountId, chatId: identity.chatId, callId: identity.callId }); }
    catch { throw new CallAgentError('voice_agent_job_failed'); }
  }
  const workspacePath = job?.workspacePath ?? defaultWorkspace;
  // A call of the Primary Admin with a call job takes over the warm process when one starts or is ready: its key serves every turn of the call.
  // The bridge compares the arguments hash at the first turn; a warm process with other arguments is replaced there (a cold start on the warm key).
  const claim = job && deps.warm ? deps.warm.claim({ accountId: identity.accountId, chatId: identity.chatId }) : null;
  const key = claim?.key ?? callResidentKeyOf(identity.accountId, identity.chatType, identity.chatId, account?.id ?? 'claude');
  // The prompt is built at the first reply and stays the same for the call. Before that, the route can tell that the greeting was not spoken.
  let greetingText = greeting;
  let systemPrompt: string | null = null;
  // The model is read once for the call (the setting at the start). A running call keeps it; the arguments hash makes the next call start a new process.
  const model = resolveCallAgentModel(hooks?.model);
  // A process of an earlier call must not serve this call. The warm process is the one process that stays.
  if (!claim) runner.resetResident?.(key);
  let warmSettled = claim === null;
  let closed = false;
  let toolsTraced = false;
  let failure: string | null = null;
  const trace = (code: string, info: string, kind: VoiceTraceKind): void => { try { hooks?.trace(code, info, kind); } catch { /* the record is an observer */ } };
  // Background sub-agents: the count of starts, the open ones (task id -> number and start time) and the count of results.
  // The key has no call id: an owner token tells this agent from an agent of the same chat that is created before the old one closes.
  const owner = Symbol('call-agent');
  callResidentKeys.set(key, owner);
  const owns = (): boolean => callResidentKeys.get(key) === owner;
  let backgroundStarts = 0;
  let backgroundResults = 0;
  const openBackground = new Map<string, { n: number; at: number }>();
  let backgroundHandler: ((text: string, n: number) => void) | null = null;
  const unsubscribers: Array<() => void> = [];
  const keep = (unsubscribe: (() => void) | void): void => { if (typeof unsubscribe === 'function') unsubscribers.push(unsubscribe); };
  keep(runner.onSubagentEvent?.((event) => {
    if (event.key !== key || !owns()) return;
    if (event.type === 'started') {
      if (closed || openBackground.has(event.taskId)) return;
      backgroundStarts += 1;
      openBackground.set(event.taskId, { n: backgroundStarts, at: Date.now() });
      trace('voice_agent_background_start', `n:${backgroundStarts}`, 'background');
    } else if (event.type === 'ended') {
      const open = openBackground.get(event.taskId);
      if (!open) return;
      openBackground.delete(event.taskId);
      trace('voice_agent_background_done', `n:${open.n}:ms:${Date.now() - open.at}`, 'background');
    } else {
      // The process closed (the call ended): each sub-agent that has not ended gives no result.
      for (const open of openBackground.values()) trace('voice_agent_background_dropped', `n:${open.n}`, 'background');
      openBackground.clear();
    }
  }));
  keep(runner.onAutonomousReply?.((event) => {
    if (event.key !== key || !owns()) return;
    for (const text of event.texts) {
      backgroundResults += 1;
      if (closed || !backgroundHandler) { trace('voice_agent_background_dropped', `r:${backgroundResults}`, 'background'); continue; }
      try { backgroundHandler(text, backgroundResults); } catch { /* the route handles its own errors */ }
    }
  }));
  return {
    dropGreeting: () => { greetingText = ''; },
    noteFailure: (code) => { failure ??= code; },
    onBackgroundReply: (handler) => { backgroundHandler = handler; },
    reply: async (text, signal) => {
      if (closed) throw new CallAgentError('voice_agent_closed');
      systemPrompt ??= buildCallSystemPrompt(persona, greetingText, job);
      // The call job ended (cancelled by an account pause or a control change, or finished): the call says nothing more and ends.
      if (job && !(await job.isRunning().catch(() => false))) throw new CallAgentError('voice_call_job_ended');
      // The warm-up turn and the first call turn never run together: the first turn waits until the warm-up turn has ended.
      if (!warmSettled) {
        await new Promise<void>((resolve) => {
          const done = (): void => { signal.removeEventListener('abort', done); resolve(); };
          signal.addEventListener('abort', done, { once: true });
          void claim!.settled.then(done);
        });
        warmSettled = true;
        if (signal.aborted) throw new CallAgentError('voice_agent_aborted');
      }
      const request = buildCallRequest({ job, accountId: identity.accountId, chatId: identity.chatId, ...(identity.callId ? { callId: identity.callId } : {}),
        account, workspacePath, prompt: text });
      const turn: ResidentTurnOptions = buildCallTurn({ key, systemPrompt, model, job,
        bindMcp: (fresh) => {
          if (!job) return fresh ? null : 'rebound';
          const bound = job.bind(key, fresh);
          // The call job holds the token now: the job of the warm process ends (its binding is released first, so the token stays).
          if (bound !== null) claim?.adopted();
          // The call goes on without tools: one record with the real code.
          if (bound === null && fresh && !toolsTraced) { toolsTraced = true; hooks?.trace('voice_agent_tools_unavailable', job.bindCode() ?? 'bind_failed'); }
          return bound;
        },
        // The tool trace: tool name, ok or err with the real error code. Never the input, the output or the reply text.
        onToolResult: (result) => trace('voice_agent_tool', toolTraceInfo(result), 'tool') });
      const abort = (): void => { runner.resetResident?.(key); };
      signal.addEventListener('abort', abort, { once: true });
      try {
        for await (const event of runner.runResident!(request, turn)) {
          if (signal.aborted) throw new CallAgentError('voice_agent_aborted');
          if (event.type === 'completed') return event.finalText;
          if (event.type === 'failed') throw new CallAgentError(`voice_agent_failed:${event.code.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 40)}`, failureInfoOf(event.detail));
          if (event.type === 'cancelled') throw new CallAgentError('voice_agent_aborted');
        }
        throw new CallAgentError('voice_agent_failed:no_result');
      } finally {
        signal.removeEventListener('abort', abort);
      }
    },
    close: () => {
      if (closed) return;
      closed = true;
      // The reset ends the process: the sub-agents that run give the `interrupted` event here, so the listeners stay until after it.
      runner.resetResident?.(key);
      for (const unsubscribe of unsubscribers.splice(0)) { try { unsubscribe(); } catch { /* ignore */ } }
      if (owns()) callResidentKeys.delete(key);
      // The call job ends with the call: `completed`, or `failed` with the real code of the end.
      const ending = job ? job.finish(failure === null ? { ok: true } : { ok: false, code: failure }).catch(() => undefined) : Promise.resolve();
      // The call ended (any caller): the next warm process starts after the call job ended (its end releases the MCP token of the key).
      try { deps.warm?.callEnded(ending, claim); } catch { /* the warm process is an optimization */ }
    },
  };
}
