// Assembly of the Agent account call (docs/architecture/agent-line-call.md).
// The feature is off until the app setting `agent_line_call_enabled` is true. While it is off, no call service, no stream server, no voice
// service and no codec exist, and `tools` is undefined (the MCP service then lists no `line_call_*` tool). The worker still answers no call:
// Main sends `answerCall` only from this service.
import { AgentTaskRepository, OfficialLineCallRepository, currentRoleAccountId, mayAnswerAgentCall } from '@line-agent/database';
import type { Pool } from 'pg';
import { createMediaClient, type OfficialLineCallTools } from './services/official-line-call/index.js';
import { VoiceService, type CallAgentDeps, type OpenAiVoiceKey, type VoiceServiceDeps } from './services/official-line-call-voice/index.js';
import { AgentCallService, createCodecFactoryLoader, type AgentCallGateway, type AgentCallTrace, type LineCallTools } from './services/agent-line-call/index.js';

export interface AgentLineCallWiringDeps {
  pool: Pool;
  /** The worker gateway parts for the call. Absent: the feature never starts. */
  gateway: AgentCallGateway | undefined;
  /** The `process-entry.js` of the line worker: the Opus codec is loaded from the folder of this file. */
  workerEntry: string;
  /** The folder `dist/line-media/v1` (text to speech of the local voice route). */
  mediaResourceRoot: string;
  isAgentAccount(accountId: string): Promise<boolean>;
  isAccountVerified(accountId: string): Promise<boolean>;
  onFailure(slug: string, error?: unknown): void;
  /** One bounded record of an incoming call stage (the operational audit). */
  onTrace?(entry: AgentCallTrace): void;
  isClosing(): boolean;
  voice?: {
    key: Pick<OpenAiVoiceKey, 'read'>;
    downloads: VoiceServiceDeps['downloads'];
    persona(): Promise<string>;
    /** The Agent of the local route. Its `job` gives the call job (the permissions and the tools of the call). */
    agent: CallAgentDeps;
  };
}

export interface AgentLineCallWiring {
  /** The MCP call tools while the feature is on; undefined while it is off. */
  readonly tools: LineCallTools | undefined;
  /** The call tools with the official names (the voice service); undefined while the feature is off. */
  readonly officialTools: OfficialLineCallTools | undefined;
  initialize(): Promise<void>;
  /** True while the feature runs. */
  readonly running: boolean;
  /** The bounded code of the last failed start (`agent_line_call_unavailable` without a gateway); null when there is none. */
  readonly lastError: string | null;
  /** True while a change (start or stop) has not ended. `lastError` is not final then. */
  readonly starting: boolean;
  /** Starts (true) or stops (false) the feature. Calls are serialized. It never throws: read `running` and `lastError` after it. */
  apply(on: boolean): Promise<void>;
  shutdown(): Promise<void>;
  verifyVoiceModel(): void;
  /** A setting of the call Agent changed (voice route or model, greeting, provider, policy): the warm call process is replaced. */
  refreshWarm(): void;
  /** True while the feature runs and a call exists. */
  callActive(): boolean;
}

interface Running {
  service: AgentCallService;
  stop(): Promise<void>;
  verifyVoiceModel(): void;
  refreshWarm(): void;
}

const UNAVAILABLE_CODE = 'agent_line_call_unavailable';

/** A bounded machine code of a start failure: the `code` of the error when it is one, else a fixed code. */
function failureCodeOf(error: unknown): string {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === 'string' && /^[A-Za-z0-9_:]{1,60}$/.test(code) ? `agent_line_call_start_failed:${code}`.toLowerCase() : 'agent_line_call_start_failed';
}

export function createAgentLineCallWiring(deps: AgentLineCallWiringDeps): AgentLineCallWiring {
  const calls = new OfficialLineCallRepository(deps.pool);
  const agentTasks = new AgentTaskRepository(deps.pool);
  let running: Running | null = null;
  let chain: Promise<void> = Promise.resolve();
  let closed = false;
  /** The bounded code of the last failed start; null when the last change worked. */
  let lastError: string | null = null;
  /** The number of changes in the chain that have not ended. */
  let pending = 0;

  const start = async (): Promise<Running | null> => {
    const gateway = deps.gateway;
    if (!gateway) return null;
    const service = new AgentCallService({
      gateway, calls, isAgentAccount: deps.isAgentAccount, isAccountVerified: deps.isAccountVerified,
      // The answer rule is the one Agent permission whitelist (call.answer), read again for each answer.
      mayAnswer: (accountId, callerMid) => mayAnswerAgentCall(deps.pool, accountId, callerMid),
      loadCodec: createCodecFactoryLoader(deps.workerEntry), onFailure: deps.onFailure,
      ...(deps.onTrace ? { onTrace: deps.onTrace } : {}),
      voiceAttached: !!deps.voice,
    });
    try { await service.start(); } catch (error) { await service.stop().catch(() => undefined); throw error; }
    let voice: VoiceService | null = null;
    let unsubscribe: (() => void) | null = null;
    if (deps.voice) {
      voice = new VoiceService({
        tools: service.officialTools, media: createMediaClient({ resourceRoot: deps.mediaResourceRoot }), settings: calls,
        key: deps.voice.key, downloads: deps.voice.downloads, persona: deps.voice.persona, greeting: () => calls.getAgentCallGreeting(),
        accountId: async () => service.currentAccountId(), agent: deps.voice.agent, currentState: () => service.current(),
        onFailure: (slug, error) => deps.onFailure(slug.replace(/^official_line_call:voice:/, 'official_line_call:agent:'), error),
        openPlayback: service.openPlayback,
        onTrace: (callId, code, info) => service.traceVoice(callId, code, info),
        // The warm call Agent: the Agent account and the Primary Admin are read again at each start of the warm process.
        warm: {
          agentAccountId: () => currentRoleAccountId(deps.pool, 'AGENT', { activeOnly: true }),
          primaryAdminMid: () => agentTasks.primaryAdminMid(),
          trace: (code, info) => {
            void currentRoleAccountId(deps.pool, 'AGENT', { activeOnly: true }).then((accountId) => { if (accountId) service.traceWarm(accountId, code, info); }).catch(() => undefined);
          },
        },
      });
      const watching = voice;
      unsubscribe = service.onChange((next, prev) => watching.onCallChange(next, prev));
    }
    return {
      service,
      verifyVoiceModel: () => { voice?.verifyLocalModel(); },
      refreshWarm: () => { voice?.refreshWarm(); },
      stop: async () => {
        unsubscribe?.();
        const stoppingVoice = voice;
        voice = null;
        await stoppingVoice?.stop().catch(() => undefined);
        await service.stop().catch(() => undefined);
      },
    };
  };

  const run = (target: () => Promise<boolean>): Promise<void> => {
    pending += 1;
    chain = chain.then(async () => {
      const on = await target();
      if (on && !running && !closed && !deps.isClosing()) {
        running = await start();
        // No gateway: the feature cannot start, and the caller must see it.
        lastError = running ? null : UNAVAILABLE_CODE;
      } else if (!on && running) {
        const current = running;
        running = null;
        lastError = null;
        await current.stop();
      } else if (!on) lastError = null;
    }).catch((error: unknown) => {
      lastError = failureCodeOf(error);
      deps.onFailure('official_line_call:agent:apply_failed', error);
    }).finally(() => { pending -= 1; });
    return chain;
  };
  const stored = (fallback: boolean) => async (): Promise<boolean> =>
    calls.isAgentCallEnabled().catch((error: unknown) => { deps.onFailure('official_line_call:agent:setting_read_failed', error); return fallback; });

  return {
    get tools() { return running?.service.tools; },
    get officialTools() { return running?.service.officialTools; },
    get running() { return running !== null; },
    get lastError() { return lastError; },
    get starting() { return pending > 0; },
    initialize: () => run(stored(false)),
    apply: (on) => run(stored(on)),
    shutdown: () => { closed = true; return run(async () => false); },
    verifyVoiceModel: () => { running?.verifyVoiceModel(); },
    refreshWarm: () => { running?.refreshWarm(); },
    callActive: () => (running?.service.current().phase ?? 'none') !== 'none',
  };
}
