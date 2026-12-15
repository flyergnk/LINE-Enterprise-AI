// The Agent turn of the local voice route: one resident Claude process for one call.
// A call that has a call job (an Agent account call, docs/architecture/agent-line-call.md) runs with the tools and the permissions that the
// job gives: the same whitelist and the same tools as a text chat of the caller. A call without a job has no MCP tools and no local tools.
// The process has no resume. It is replaced at the start of the call and killed at the end.
// No text of the call is logged or kept here, and the call writes no event, output or delivery row of the Agent.
import { randomUUID } from 'node:crypto';
import type { AgentRunExtensions, AgentRunRequest, AgentToolPolicy } from '@line-agent/contracts';
import type { ResidentTurnOptions } from '@line-agent/agent-bridge';
import type { AgentRunner } from '../agent-service.js';
import { withMcpSkill } from '../mcp-skill.js';
import { buildCallInstructions } from './openai-realtime.js';

/** The marker that ends a reply when the caller wants to end the call. */
export const HANG_UP_MARKER = '[[HANG_UP]]';

/** Model of the call turns. */
export const CALL_AGENT_MODEL = 'haiku';
const TURN_TIMEOUT_MS = 60_000;
const TURN_STALL_MS = 45_000;

export class CallAgentError extends Error {
  constructor(readonly code: string) { super(code); this.name = 'CallAgentError'; }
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
}

/** Opens the call job of an Agent account call. Null: the caller has no right to a job, so the call has no tools. */
export interface CallJobProvider {
  open(identity: { accountId: string; chatId: string; callId: string }): Promise<CallJobPlan | null>;
}

export interface CallAgentDeps {
  runner: Pick<AgentRunner, 'runResident' | 'resetResident'>;
  /** The provider of the Agent. Only `claude` can run a call turn. */
  provider(): Promise<string>;
  /** The Claude account source (undefined: the system source). */
  account(): Promise<{ id: string; kind: 'system' | 'managed' } | undefined>;
  /** A folder inside the workspace roots. */
  workspacePath(): Promise<string>;
  /** The call job of the Agent account call. Absent (the official LINE route): the call has no tools. */
  job?: CallJobProvider;
}

export interface CallAgentIdentity {
  accountId: string;
  chatType: string;
  chatId: string;
  /** The id of the call. */
  callId?: string;
}

/** What the prompt of a call with tools adds: the MCP skill and the identity block of the call job. */
export interface CallAgentToolsPrompt { skill: string | null; identityBlock: string | null }

/** The system prompt of a call turn: the call rules, the persona, and the hang-up marker. `tools` is set for a call that has a call job. */
export function buildCallAgentPrompt(persona: string, greeting = '', tools: CallAgentToolsPrompt | null = null): string {
  const said = greeting.trim();
  const body = [
    buildCallInstructions({ persona, language: 'zh-TW' }),
    ...(said ? ['', `Your first words in this call are fixed text that the system speaks to the caller as your first turn: 「${said}」`,
      'Do not say these words again.'] : []),
    ...(tools?.identityBlock ? ['', tools.identityBlock] : []),
    '',
    tools ? 'The tool hang_up in the rules above does not exist in this call. End the call with the marker below.'
      : 'This call has no tools. Ignore the tool name in the rules above.',
    `When the caller wants to end the call, say goodbye and end the reply with ${HANG_UP_MARKER}.`,
    'Write plain spoken text. Do not use lists, tables or markdown.',
  ].join('\n');
  return tools ? withMcpSkill(tools.skill, body) : body;
}

/** Splits a final `[[HANG_UP]]` marker from a reply. */
export function splitHangUp(reply: string): { text: string; hangUp: boolean } {
  const trimmed = reply.trimEnd();
  if (trimmed.endsWith(HANG_UP_MARKER)) return { text: trimmed.slice(0, -HANG_UP_MARKER.length).trim(), hangUp: true };
  return { text: reply.trim(), hangUp: false };
}

/** Creates the Agent of one call. Throws CallAgentError when the provider is not Claude or the runner has no resident support. */
export async function createCallAgent(deps: CallAgentDeps, identity: CallAgentIdentity, persona: string, greeting = '',
  hooks?: { trace(code: string, info?: string): void }): Promise<CallAgent> {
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
  const key = JSON.stringify(['claude', ['call', identity.accountId, identity.chatType, identity.chatId], 0, account?.id ?? 'claude']);
  // The prompt is built at the first reply and stays the same for the call. Before that, the route can tell that the greeting was not spoken.
  let greetingText = greeting;
  let systemPrompt: string | null = null;
  // A process of an earlier call must not serve this call.
  runner.resetResident?.(key);
  let closed = false;
  let toolsTraced = false;
  let failure: string | null = null;
  return {
    dropGreeting: () => { greetingText = ''; },
    noteFailure: (code) => { failure ??= code; },
    reply: async (text, signal) => {
      if (closed) throw new CallAgentError('voice_agent_closed');
      systemPrompt ??= buildCallAgentPrompt(persona, greetingText, job ? { skill: job.skill, identityBlock: job.identityBlock } : null);
      // The call job ended (cancelled by an account pause or a control change, or finished): the call says nothing more and ends.
      if (job && !(await job.isRunning().catch(() => false))) throw new CallAgentError('voice_call_job_ended');
      // The tools are exactly those of the plan (the same policy as a text job of the caller). The source is a LINE direct chat of the caller,
      // so the Claude arguments and the hooks equal those of a text job of the same sender in the same chat.
      const tools: AgentToolPolicy = job
        ? job.tools
        : { localTools: false, fileRead: false, fileWrite: false, linkedReadDirs: [], projectDirs: [], workspaceRootDir: null, level: 'read_only',
          webTools: false, interactiveApproval: false, approvalMode: 'none' };
      const source: AgentRunRequest['source'] = job
        ? { type: 'line', accountId: identity.accountId, chatType: 'direct', chatId: identity.chatId, messageId: `call:${identity.callId ?? job.jobId}` }
        : { type: 'ui', requestId: randomUUID() };
      const request: AgentRunRequest = {
        jobId: randomUUID(), provider: 'claude', source, prompt: text, workspacePath, tools,
        ...(job?.extensions ? { extensions: job.extensions } : {}),
        ...(account ? { account } : {}),
      };
      const turn: ResidentTurnOptions = { key, systemPrompt, model: CALL_AGENT_MODEL,
        mcpEndpoint: job ? job.mcpEndpoint : null,
        bindMcp: (fresh) => {
          if (!job) return fresh ? null : 'rebound';
          const bound = job.bind(key, fresh);
          // The call goes on without tools: one record with the real code.
          if (bound === null && fresh && !toolsTraced) { toolsTraced = true; hooks?.trace('voice_agent_tools_unavailable', job.bindCode() ?? 'bind_failed'); }
          return bound;
        }, timeoutMs: TURN_TIMEOUT_MS, stallMs: TURN_STALL_MS, pinned: true,
        // The call text must not be saved in a transcript file of the CLI.
        persist: false };
      const abort = (): void => { runner.resetResident?.(key); };
      signal.addEventListener('abort', abort, { once: true });
      try {
        for await (const event of runner.runResident!(request, turn)) {
          if (signal.aborted) throw new CallAgentError('voice_agent_aborted');
          if (event.type === 'completed') return event.finalText;
          if (event.type === 'failed') throw new CallAgentError(`voice_agent_failed:${event.code.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 40)}`);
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
      runner.resetResident?.(key);
      // The call job ends with the call: `completed`, or `failed` with the real code of the end.
      if (job) void job.finish(failure === null ? { ok: true } : { ok: false, code: failure }).catch(() => undefined);
    },
  };
}
