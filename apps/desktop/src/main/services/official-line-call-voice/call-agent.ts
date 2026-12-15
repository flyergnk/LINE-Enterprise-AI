// The Agent turn of the local voice route: one resident Claude process for one call.
// The process has no MCP tools, no local tools and no resume. It is replaced at the start of the call and killed at the end.
// No text of the call is logged or kept here.
import { randomUUID } from 'node:crypto';
import type { AgentRunRequest } from '@line-agent/contracts';
import type { ResidentTurnOptions } from '@line-agent/agent-bridge';
import type { AgentRunner } from '../agent-service.js';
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
  /** Kills the process of this call. */
  close(): void;
}

export interface CallAgentDeps {
  runner: Pick<AgentRunner, 'runResident' | 'resetResident'>;
  /** The provider of the Agent. Only `claude` can run a call turn. */
  provider(): Promise<string>;
  /** The Claude account source (undefined: the system source). */
  account(): Promise<{ id: string; kind: 'system' | 'managed' } | undefined>;
  /** A folder inside the workspace roots. */
  workspacePath(): Promise<string>;
}

export interface CallAgentIdentity {
  accountId: string;
  chatType: string;
  chatId: string;
}

/** The system prompt of a call turn: the call rules, the persona, and the hang-up marker. */
export function buildCallAgentPrompt(persona: string): string {
  return [
    buildCallInstructions({ persona, language: 'zh-TW' }),
    '',
    'This call has no tools. Ignore the tool name in the rules above.',
    `When the caller wants to end the call, say goodbye and end the reply with ${HANG_UP_MARKER}.`,
    'Write plain spoken text. Do not use lists, tables or markdown.',
  ].join('\n');
}

/** Splits a final `[[HANG_UP]]` marker from a reply. */
export function splitHangUp(reply: string): { text: string; hangUp: boolean } {
  const trimmed = reply.trimEnd();
  if (trimmed.endsWith(HANG_UP_MARKER)) return { text: trimmed.slice(0, -HANG_UP_MARKER.length).trim(), hangUp: true };
  return { text: reply.trim(), hangUp: false };
}

/** Creates the Agent of one call. Throws CallAgentError when the provider is not Claude or the runner has no resident support. */
export async function createCallAgent(deps: CallAgentDeps, identity: CallAgentIdentity, persona: string): Promise<CallAgent> {
  if ((await deps.provider()) !== 'claude') throw new CallAgentError('voice_agent_provider_unsupported');
  const { runner } = deps;
  if (typeof runner.runResident !== 'function') throw new CallAgentError('voice_agent_unavailable');
  const account = await deps.account();
  const workspacePath = await deps.workspacePath();
  const key = JSON.stringify(['claude', ['call', identity.accountId, identity.chatType, identity.chatId], 0, account?.id ?? 'claude']);
  const systemPrompt = buildCallAgentPrompt(persona);
  // A process of an earlier call must not serve this call.
  runner.resetResident?.(key);
  let closed = false;
  return {
    reply: async (text, signal) => {
      if (closed) throw new CallAgentError('voice_agent_closed');
      const request: AgentRunRequest = {
        jobId: randomUUID(), provider: 'claude', source: { type: 'ui', requestId: randomUUID() }, prompt: text, workspacePath,
        tools: { localTools: false, fileRead: false, fileWrite: false, linkedReadDirs: [], projectDirs: [], workspaceRootDir: null, level: 'read_only',
          webTools: false, interactiveApproval: false, approvalMode: 'none' },
        ...(account ? { account } : {}),
      };
      const turn: ResidentTurnOptions = { key, systemPrompt, model: CALL_AGENT_MODEL, mcpEndpoint: null,
        bindMcp: (fresh) => (fresh ? null : 'rebound'), timeoutMs: TURN_TIMEOUT_MS, stallMs: TURN_STALL_MS, pinned: true,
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
    close: () => { if (closed) return; closed = true; runner.resetResident?.(key); },
  };
}
