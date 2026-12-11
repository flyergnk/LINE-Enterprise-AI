import { describe, expect, it } from 'vitest';
import type { AgentEvent, AgentRunRequest, SafeDiagnostic, WritableConversationKey } from '@line-agent/contracts';
import type { AgentRepository, PendingFailureInput, RouteDecision } from '@line-agent/database';
import { AgentService, RESIDENT_TURN_TIMEOUT_MS, type AgentAccountSources, type AgentFailover, type AgentRunner, type InternalMcpLauncher } from './agent-service.js';
import { fullToolsEnvironment } from './agent-service-test-support.js';
import type { FailedAgentEvent } from './agent-self-heal.js';
import { isHermesResumeFailure } from './hermes-resume-retry.js';

// Stage 3 package 2: the dispatch routing of a Hermes job. A Hermes job runs on the one-shot path like a Codex job, never on a
// resident process, and a failure of it ends the job safely: no routing, no pending turn row, no continuation on another provider.
// Stage 6a: the Hermes tool whitelist — the service reads the policy row once per job (resolver injection, the same pattern as
// the segment mode) and sends the toolset list in the run request; the bridge applies it as the CLI `-t` hard whitelist.
// The fake harness follows agent-service-failover.test.ts; no real Hermes process is started and no %LOCALAPPDATA% is touched.

const key: WritableConversationKey = { accountId: 'a', chatType: 'direct', chatId: 'c' };
const rows: Record<string, { sourceId: string; kind: 'system' | 'managed' }> = {
  claude: { sourceId: 'claude', kind: 'system' }, codex: { sourceId: 'codex', kind: 'system' },
};

type RunCall = { request: AgentRunRequest; options: { timeoutMs?: number; systemPrompt?: string; judge?: boolean } | undefined };

function fixture(input: { provider?: 'hermes' | 'claude'; sourceType?: 'line' | 'schedule'; events?: () => AsyncGenerator<AgentEvent>;
  decision?: RouteDecision; enabled?: boolean; timeoutMs?: number; readToolPolicy?: () => Promise<unknown>;
  jobRequestingMid?: string; readUserToolPolicy?: (mid: string) => Promise<unknown | null>;
  // Stage 8a: a stored session (lookupSession) so the run request carries a resume id, and the committed LINE send count
  // (the self-heal send rule) plus the session write-back records the retry tests assert on.
  session?: { externalSessionId: string; generation: number } | null; committedLineSends?: () => Promise<number> } = {}) {
  const provider = input.provider ?? 'hermes';
  const sourceType = input.sourceType ?? 'line';
  const line = sourceType === 'line';
  let claimed = 0;
  const makeJob = (n: number) => ({ jobId: `job-${n}`, accountId: line ? 'a' : null, chatType: line ? 'direct' as const : null, chatId: line ? 'c' : null,
    provider, prompt: 'hi', workspacePath: 'C:\\trusted', generation: 3, status: 'running' as const, sourceType,
    sourceMessageId: line ? `m${n}` : null, sourceRequestId: line ? null : 'schedule:1', creationEpoch: 1, revision: '1',
    // Stage 7a: a direct-chat job that carries the MID of the user it was made for (agent_jobs.requesting_mid).
    ...(input.jobRequestingMid ? { requestingMid: input.jobRequestingMid } : {}) });
  const appended: AgentEvent[] = [];
  const completed: string[] = [];
  const failed: string[] = [];
  const applyCalls: unknown[] = [];
  const binds: string[] = [];
  // Stage 8a: the session write-back (bindSession) and the dead-session clear (clearExternalSession) are recorded.
  const sessionBinds: unknown[] = [];
  const cleared: unknown[][] = [];
  // Stage 6a: the service diagnostics (the policy fallback reasons land here; the fake harness collects them).
  const diagnostics: SafeDiagnostic[] = [];
  const repository = {
    async claimNext() { if (claimed >= 1) return null; claimed += 1; return makeJob(claimed); },
    async getJob() { return makeJob(claimed); },
    async sharesAgentRoomHistory() { return false; },
    async describeJobIdentity() { return { agent: null, admin: null, current: null }; },
    async lookupSession() { return input.session ?? null; },
    async appendEvent(_id: string, event: AgentEvent) { appended.push(event); },
    async bindSession(binding: unknown) { sessionBinds.push(binding); },
    async clearExternalSession(...args: unknown[]) { cleared.push(args); return true; },
    async bindSessionAccountSource(sessionKey: { provider: string }) { binds.push(sessionKey.provider); return sessionKey.provider; },
    async setJobAccountSource() {},
    async applyRoute(call: { provider: string; sessionKey?: object; sessionGeneration: number }) {
      applyCalls.push(call);
      return { switched: false, sessionKey: null, generation: call.sessionGeneration };
    },
    async listTranscriptEvents() { return []; },
    async completeJob(jobId: string) { completed.push(jobId); return { ...makeJob(claimed), status: 'completed' as const, revision: '2' }; },
    async failJob(jobId: string) { failed.push(jobId); return { ...makeJob(claimed), status: 'failed' as const, revision: '2' }; },
    async cancelJob() { return { ...makeJob(claimed), status: 'cancelled' as const, revision: '2' }; },
    async cancelConversationJobs() { return []; },
  };
  const runs: RunCall[] = [];
  const residentCalls: AgentRunRequest[] = [];
  const done = async function* (): AsyncGenerator<AgentEvent> {
    yield { type: 'started', externalSessionId: 's' };
    yield { type: 'completed', finalText: 'ok' };
  };
  const bridge: AgentRunner = {
    async *run(request, options) { runs.push({ request, options }); if (input.events) yield* input.events(); else yield* done(); },
    async *runResident(request) { residentCalls.push(request); yield* done(); },
    async cancel() {},
  };
  const launcher: InternalMcpLauncher = { mint: () => null, release: () => undefined, skill: async () => 'SKILL', endpoint: () => 'http://127.0.0.1:1/mcp',
    bindResident: () => ({ endpoint: 'http://127.0.0.1:1/mcp', token: 'tok' }) };
  // A Hermes job has no account source. The fake records every lookup so a test can prove that a Hermes job never touches one.
  // A lookup of a provider without a row yields undefined at runtime, which fails the job the same way the service does in production.
  const defaultCalls: string[] = [];
  const accountSources: AgentAccountSources = {
    async get(id) { return rows[id] ?? null; },
    async effectiveDefault(provider) { defaultCalls.push(provider); return rows[provider]!; },
  };
  const routed: unknown[] = [];
  const recorded: PendingFailureInput[] = [];
  const exhausted: string[] = [];
  const notices: Array<[string, string]> = [];
  // The turn lifecycle store: every call is recorded so a test can prove that a Hermes job opens no pending turn row.
  const storeCalls: string[] = [];
  const turnStore = {
    async get() { storeCalls.push('get'); return null; },
    async findByJob() { storeCalls.push('findByJob'); return null; },
    async recordFailure() { storeCalls.push('recordFailure'); return null; },
    async bindActiveJob() { storeCalls.push('bindActiveJob'); return false; },
    async claimSafe() { storeCalls.push('claimSafe'); return null; },
    async markCompleted() { storeCalls.push('markCompleted'); return false; },
    async markExhausted() { storeCalls.push('markExhausted'); return false; },
    async requireConfirmation() { storeCalls.push('requireConfirmation'); return false; },
    async supersedeMatching() { storeCalls.push('supersedeMatching'); return false; },
  };
  const failover: AgentFailover = {
    routing: {
      enabled: async () => input.enabled ?? true,
      // A decision that would switch to Claude: a Hermes job must never even ask, and a Claude job still does.
      routeFor: async (call) => { routed.push(call); return input.decision ?? { kind: 'switch_required', provider: 'claude', sourceId: 'claude' }; },
    },
    pendingTurns: {
      findByJob: async () => null,
      recordFailure: async (call) => { recorded.push(call); return null; },
      markExhausted: async (id) => { exhausted.push(id); return true; },
    },
    sendNotice: async (job, text) => { notices.push([job.jobId, text]); },
    turns: { store: turnStore },
  };
  const service = new AgentService(repository as unknown as AgentRepository, { current: async () => 'C:\\trusted' }, bridge, undefined, undefined,
    1, 30_000, 5_000, 1, undefined, undefined, undefined, launcher, fullToolsEnvironment, (diagnostic) => { diagnostics.push(diagnostic); }, undefined, undefined,
    { accountSources, failover, ...(input.timeoutMs !== undefined ? { residentTurnTimeoutMs: input.timeoutMs } : {}),
      ...(input.readToolPolicy !== undefined ? { readHermesToolPolicy: input.readToolPolicy } : {}),
      ...(input.readUserToolPolicy !== undefined ? { readUserToolPolicy: input.readUserToolPolicy } : {}),
      ...(input.committedLineSends !== undefined ? { committedLineSends: input.committedLineSends } : {}) });
  const kickKey = line ? key : { accountId: null, chatType: 'schedule', chatId: null } as unknown as WritableConversationKey;
  return { service, runs, residentCalls, appended, completed, failed, applyCalls, binds, sessionBinds, cleared, routed, recorded, exhausted, notices, defaultCalls, storeCalls, diagnostics, kickKey };
}

async function run(f: ReturnType<typeof fixture>): Promise<void> {
  f.service.kick(f.kickKey);
  await f.service.idle();
}

describe('AgentService Hermes dispatch (stage 3 package 2)', () => {
  it('dispatches a Hermes job on the one-shot path with the system account and the Codex one-shot timeout', async () => {
    const f = fixture();
    await run(f);
    expect(f.runs).toHaveLength(1);
    expect(f.runs[0]!.request.provider).toBe('hermes');
    expect(f.runs[0]!.request.account).toEqual({ id: 'hermes', kind: 'system' });
    expect(f.runs[0]!.options).toEqual({ timeoutMs: RESIDENT_TURN_TIMEOUT_MS });
    // Never on a resident process, never routed, never stored as an account source, never a turn row.
    expect(f.residentCalls).toEqual([]);
    expect(f.routed).toEqual([]);
    expect(f.applyCalls).toEqual([]);
    expect(f.binds).toEqual([]);
    expect(f.defaultCalls).toEqual([]);
    expect(f.storeCalls).toEqual([]);
    expect(f.recorded).toEqual([]);
    expect(f.notices).toEqual([]);
    expect(f.completed).toEqual(['job-1']);
  });

  it('shares the configured one-shot turn timeout with a Codex job', async () => {
    const f = fixture({ timeoutMs: 7777 });
    await run(f);
    expect(f.runs[0]!.options).toEqual({ timeoutMs: 7777 });
  });

  it('runs a scheduled Hermes job as a one-shot run without the turn timeout', async () => {
    const f = fixture({ sourceType: 'schedule' });
    await run(f);
    expect(f.runs).toHaveLength(1);
    expect(f.runs[0]!.request.provider).toBe('hermes');
    expect(f.runs[0]!.options).toBeUndefined();
    expect(f.residentCalls).toEqual([]);
    expect(f.routed).toEqual([]);
    expect(f.defaultCalls).toEqual([]);
    expect(f.storeCalls).toEqual([]);
    expect(f.completed).toEqual(['job-1']);
  });

  it('ends a Hermes PROVIDER_LIMIT failure safely: no route, no pending turn, no continuation on another provider', async () => {
    const f = fixture({ events: async function* () {
      yield { type: 'started', externalSessionId: 's' };
      yield { type: 'failed', code: 'PROVIDER_LIMIT', message: 'quota exhausted', retryable: false };
    } });
    await run(f);
    expect(f.runs).toHaveLength(1);
    expect(f.failed).toEqual(['job-1']);
    expect(f.appended.some((event) => event.type === 'failed' && event.code === 'PROVIDER_LIMIT')).toBe(true);
    expect(f.routed).toEqual([]);
    expect(f.applyCalls).toEqual([]);
    expect(f.recorded).toEqual([]);
    expect(f.exhausted).toEqual([]);
    expect(f.storeCalls).toEqual([]);
    expect(f.notices).toEqual([]);
  });

  it('ends a HERMES_ACCOUNT_UNSUPPORTED failure safely with the same convergence', async () => {
    const f = fixture({ events: async function* () {
      yield { type: 'started', externalSessionId: 's' };
      yield { type: 'failed', code: 'HERMES_ACCOUNT_UNSUPPORTED', message: 'a managed Hermes account is not supported', retryable: false };
    } });
    await run(f);
    expect(f.runs).toHaveLength(1);
    expect(f.failed).toEqual(['job-1']);
    expect(f.appended.some((event) => event.type === 'failed' && event.code === 'HERMES_ACCOUNT_UNSUPPORTED')).toBe(true);
    expect(f.routed).toEqual([]);
    expect(f.recorded).toEqual([]);
    expect(f.storeCalls).toEqual([]);
  });

  it('does not build a rate-limit retry turn for a PROVIDER_RATE_LIMITED failure of a Hermes job', async () => {
    const f = fixture({ events: async function* () {
      yield { type: 'started', externalSessionId: 's' };
      yield { type: 'failed', code: 'PROVIDER_RATE_LIMITED', message: 'rate limited', retryable: true };
    } });
    await run(f);
    expect(f.runs).toHaveLength(1);
    expect(f.failed).toEqual(['job-1']);
    // The rate-limit path of a normal provider opens a pending turn and schedules a retry; a Hermes job must not.
    expect(f.storeCalls).toEqual([]);
    expect(f.recorded).toEqual([]);
    expect(f.routed).toEqual([]);
  });

  it('still routes a Claude job when the switch is on (the Hermes exemption changes nothing else)', async () => {
    const f = fixture({ provider: 'claude', decision: { kind: 'use', provider: 'claude', sourceId: 'claude' } });
    await run(f);
    expect(f.routed).toHaveLength(1);
    expect(f.applyCalls).toHaveLength(1);
    // A LINE Claude job with a session key runs on the resident process exactly as before: the run keeps the routed provider.
    expect(f.runs).toHaveLength(0);
    expect(f.residentCalls).toHaveLength(1);
    expect(f.residentCalls[0]!.provider).toBe('claude');
    expect(f.residentCalls[0]!.account).toEqual({ id: 'claude', kind: 'system' });
    // A Claude job opens its turn lifecycle: the supersede call reaches the store.
    expect(f.storeCalls).toContain('supersedeMatching');
  });

  // Stage 6a: the Hermes tool whitelist is an app policy (app_settings hermes_tool_policy). The service reads the row
  // once per job through the injected resolver and sends the toolset list in the run request; the bridge applies it
  // as the CLI `-t` hard whitelist. A missing or invalid row falls back to the built-in defaults with a fixed-code
  // diagnostic; the stored list content is never logged.

  it('sends the built-in toolset defaults when the policy row is missing (stage 6a)', async () => {
    const f = fixture({ readToolPolicy: async () => null });
    await run(f);
    expect(f.runs[0]!.request.hermesToolsets).toEqual(['code_execution', 'todo', 'clarify']);
    expect(f.diagnostics).toEqual([]);
    expect(f.completed).toEqual(['job-1']);
  });

  it('sends the built-in toolset defaults when no policy resolver is wired', async () => {
    const f = fixture();
    await run(f);
    expect(f.runs[0]!.request.hermesToolsets).toEqual(['code_execution', 'todo', 'clarify']);
    expect(f.diagnostics).toEqual([]);
  });

  it('sends the configured toolset list when the policy row is valid', async () => {
    const f = fixture({ readToolPolicy: async () => ({ toolsets: ['terminal', 'file', 'mcp-agri_data'] }) });
    await run(f);
    expect(f.runs[0]!.request.hermesToolsets).toEqual(['terminal', 'file', 'mcp-agri_data']);
    expect(f.diagnostics).toEqual([]);
  });

  it('falls back to the defaults and reports the reason when the stored policy row is invalid', async () => {
    const invalid: Array<[string, unknown]> = [
      ['an empty list', { toolsets: [] }],
      ['an invalid toolset name', { toolsets: ['Terminal'] }],
      ['a toolsets field that is not an array', { toolsets: 'terminal' }],
      ['more names than the limit', { toolsets: Array.from({ length: 25 }, (_unused, index) => `tool_${index}`) }],
      ['a row without the toolsets field', { nope: true }],
      ['a row that is not an object', ['terminal']],
    ];
    for (const [label, policy] of invalid) {
      const f = fixture({ readToolPolicy: async () => policy });
      await run(f);
      expect(f.runs[0]!.request.hermesToolsets, label).toEqual(['code_execution', 'todo', 'clarify']);
      // The diagnostic carries the reason code only, never the stored list content.
      expect(f.diagnostics, label).toHaveLength(1);
      expect(f.diagnostics[0]!.detail, label).toMatch(/^code:HERMES_TOOL_POLICY_INVALID/);
      expect(f.diagnostics[0]!.stage, label).toBe('prepare');
      expect(f.completed, label).toEqual(['job-1']);
    }
  });

  it('reports a policy read failure and keeps the job on the built-in defaults', async () => {
    const f = fixture({ readToolPolicy: async () => { throw new Error('the settings row could not be read'); } });
    await run(f);
    expect(f.runs[0]!.request.hermesToolsets).toEqual(['code_execution', 'todo', 'clarify']);
    expect(f.completed).toEqual(['job-1']);
    expect(f.diagnostics).toHaveLength(1);
    expect(f.diagnostics[0]!.detail).toBe('code:HERMES_TOOL_POLICY_READ_FAILED');
  });
});

// Stage 7a: the per-user Hermes tool policy (user_tool_policies). A direct-chat job that carries a requesting MID
// uses that user's row when it is usable; a missing row keeps the global policy; a bad row falls back to the global
// policy with a fixed-code diagnostic. A job without a requesting MID never reads the user table at all.

describe('AgentService Hermes per-user tool policy (stage 7a)', () => {
  it('sends the user whitelist when the job carries a requesting MID with a valid user row', async () => {
    const mids: string[] = [];
    const f = fixture({ jobRequestingMid: 'U-user', readUserToolPolicy: async (mid) => { mids.push(mid); return { mid, toolsets: ['terminal', 'todo'] }; },
      readToolPolicy: async () => ({ toolsets: ['code_execution', 'clarify'] }) });
    await run(f);
    expect(mids).toEqual(['U-user']);
    // The user row overrides the global policy; the global row is not consulted for the list.
    expect(f.runs[0]!.request.hermesToolsets).toEqual(['terminal', 'todo']);
    expect(f.diagnostics).toEqual([]);
    expect(f.completed).toEqual(['job-1']);
  });

  it('falls back to the global policy when the user has no row', async () => {
    const f = fixture({ jobRequestingMid: 'U-unknown', readUserToolPolicy: async () => null,
      readToolPolicy: async () => ({ toolsets: ['terminal', 'file'] }) });
    await run(f);
    expect(f.runs[0]!.request.hermesToolsets).toEqual(['terminal', 'file']);
    expect(f.diagnostics).toEqual([]);
  });

  it('falls back to the global policy and reports the reason when the user row is unusable', async () => {
    const invalid: Array<[string, unknown]> = [
      ['an empty list', { toolsets: [] }],
      ['an invalid toolset name', { toolsets: ['Terminal'] }],
      ['a toolsets field that is not an array', { toolsets: 'terminal' }],
      ['more names than the limit', { toolsets: Array.from({ length: 25 }, (_unused, index) => `tool_${index}`) }],
      ['a row without the toolsets field', { nope: true }],
      ['a row that is not an object', ['terminal']],
    ];
    for (const [label, row] of invalid) {
      const f = fixture({ jobRequestingMid: 'U-bad', readUserToolPolicy: async () => row,
        readToolPolicy: async () => ({ toolsets: ['terminal', 'file'] }) });
      await run(f);
      expect(f.runs[0]!.request.hermesToolsets, label).toEqual(['terminal', 'file']);
      // The diagnostic carries the reason code only; the stored user list content is never logged.
      expect(f.diagnostics, label).toHaveLength(1);
      expect(f.diagnostics[0]!.detail, label).toBe('code:HERMES_USER_TOOL_POLICY_INVALID');
      expect(f.diagnostics[0]!.stage, label).toBe('prepare');
      expect(f.completed, label).toEqual(['job-1']);
    }
  });

  it('falls back to the built-in defaults when the user row is unusable and the global policy is missing', async () => {
    const f = fixture({ jobRequestingMid: 'U-bad', readUserToolPolicy: async () => ({ toolsets: [] }), readToolPolicy: async () => null });
    await run(f);
    expect(f.runs[0]!.request.hermesToolsets).toEqual(['code_execution', 'todo', 'clarify']);
    expect(f.diagnostics).toHaveLength(1);
    expect(f.diagnostics[0]!.detail).toBe('code:HERMES_USER_TOOL_POLICY_INVALID');
  });

  it('reports a user row read failure and keeps the job on the global policy', async () => {
    const f = fixture({ jobRequestingMid: 'U-read-fail', readUserToolPolicy: async () => { throw new Error('the user row could not be read'); },
      readToolPolicy: async () => ({ toolsets: ['terminal'] }) });
    await run(f);
    expect(f.runs[0]!.request.hermesToolsets).toEqual(['terminal']);
    expect(f.diagnostics).toHaveLength(1);
    expect(f.diagnostics[0]!.detail).toBe('code:HERMES_TOOL_POLICY_READ_FAILED');
    expect(f.completed).toEqual(['job-1']);
  });

  it('never reads the user table for a job without a requesting MID', async () => {
    const mids: string[] = [];
    const f = fixture({ readUserToolPolicy: async (mid) => { mids.push(mid); return { toolsets: ['terminal'] }; },
      readToolPolicy: async () => ({ toolsets: ['file'] }) });
    await run(f);
    expect(mids).toEqual([]);
    expect(f.runs[0]!.request.hermesToolsets).toEqual(['file']);
    expect(f.diagnostics).toEqual([]);
  });
});

// 階段⑧a：Hermes job 的 resume 型失敗自愈。Hermes CLI 把兩種 resume 失敗（session 不存在、session 建立時的工具政策與
// 本次 `-t` 白名單衝突）都折進 PROVIDER_FAILED，指紋只在 message 文字裡；服務以 isHermesResumeFailure 偵測指紋，
// 比照 Codex retry-without-resume 先例把同一個 job 不帶 --resume 重跑一次，成功後新 session id 經既有寫回鏈覆蓋舊值。
// 無指紋的失敗、或本來就沒帶 resume 的執行，完全不重試（既有行為不動）。

const noSessionFoundFailure: AgentEvent = { type: 'failed', code: 'PROVIDER_FAILED',
  message: "Hermes 無法完成這次工作：No session found matching 'local-9f3c2e7a'.", retryable: false };
const resumePolicyConflictFailure: AgentEvent = { type: 'failed', code: 'PROVIDER_FAILED',
  message: 'Hermes 無法完成這次工作：Resume retains gateway session policy; creation overrides are unsupported on resume. -t/--toolsets differs from this session.', retryable: false };
// 重試成功的新 session：started 帶新 id 與 workspacePath（bridge 對 started 事件加的欄位），completed 後寫回。
const freshStarted: AgentEvent = { type: 'started', externalSessionId: 'fresh-session', workspacePath: 'C:\\trusted' };
const storedSession = { externalSessionId: 'old-hermes-session', generation: 3 };

/** 依序給每次 run 的事件：run 1 拿 stages[0]，run 2 拿 stages[1]，之後重用最後一組。
 * 索引在 yield 之前遞增：self-heal 的 hold 路徑會在失敗事件處 break，生成器終止時來不及跑後面的遞增。 */
function stagedEvents(...stages: AgentEvent[][]): () => AsyncGenerator<AgentEvent> {
  let index = 0;
  return async function* () {
    const stage = stages[Math.min(index, stages.length - 1)]!;
    index += 1;
    yield* stage;
  };
}

describe('isHermesResumeFailure (stage 8a fingerprint detection)', () => {
  const failed = (message: string, detail?: string): FailedAgentEvent =>
    ({ type: 'failed', code: 'PROVIDER_FAILED', message, retryable: false, ...(detail ? { detail } : {}) });
  it('matches the three CLI fingerprints case-insensitively in the message', () => {
    expect(isHermesResumeFailure(failed("No session found matching 'local-abc'."))).toBe(true);
    expect(isHermesResumeFailure(failed('NO SESSION FOUND'))).toBe(true);
    expect(isHermesResumeFailure(failed('creation overrides are unsupported on resume.'))).toBe(true);
    expect(isHermesResumeFailure(failed('-t/--toolsets differs from this session.'))).toBe(true);
  });
  it('does not match ordinary provider failures', () => {
    expect(isHermesResumeFailure(failed('the local model endpoint refused the request.'))).toBe(false);
    expect(isHermesResumeFailure(failed('Hermes 無法完成這次工作。'))).toBe(false);
    expect(isHermesResumeFailure(failed('session limit reached', 'after_self_heal'))).toBe(false);
  });
  it('checks the detail field too (defensive: the current contract slug cannot carry a fingerprint)', () => {
    expect(isHermesResumeFailure(failed('plain', 'unsupported on resume'))).toBe(true);
  });
});

describe('AgentService Hermes resume retry (stage 8a)', () => {
  it('retries once without resume after a "No session found" failure and writes the new session id back', async () => {
    const f = fixture({ session: storedSession, committedLineSends: async () => 0,
      events: stagedEvents([noSessionFoundFailure], [freshStarted, { type: 'completed', finalText: 'ok' }]) });
    await run(f);
    // Run 1 carried the stored session; run 2 is fresh: same job, same prompt, same tool whitelist, no resume id.
    expect(f.runs).toHaveLength(2);
    expect(f.runs[0]!.request.resumeSessionId).toBe('old-hermes-session');
    expect(f.runs[1]!.request.resumeSessionId).toBeUndefined();
    expect(f.runs[1]!.request.provider).toBe('hermes');
    expect(f.runs[1]!.request.prompt).toBe(f.runs[0]!.request.prompt);
    expect(f.runs[1]!.request.hermesToolsets).toEqual(f.runs[0]!.request.hermesToolsets);
    // The job completes normally; the failure of attempt 1 is held back and never reaches the event log.
    expect(f.completed).toEqual(['job-1']);
    expect(f.failed).toEqual([]);
    expect(f.appended.some((event) => event.type === 'failed')).toBe(false);
    // The new session id overwrites the stored one through the existing write-back chain (started -> pendingSession -> bindSession).
    expect(f.sessionBinds).toContainEqual(expect.objectContaining({ externalSessionId: 'fresh-session', generation: 3, provider: 'hermes' }));
    // The dead session is cleared before the retry; one fixed-code diagnostic marks the recovery (no sensitive content).
    expect(f.cleared).toEqual([[expect.objectContaining({ accountId: 'a', provider: 'hermes' }), 3, 'old-hermes-session']]);
    expect(f.diagnostics.map((diagnostic) => [diagnostic.detail, diagnostic.outcome])).toEqual([['hermes_resume_retry', 'recovered']]);
  });

  it('retries once without resume after a resume policy conflict ("unsupported on resume" / "--toolsets differs")', async () => {
    const conflicts: FailedAgentEvent[] = [
      resumePolicyConflictFailure,
      { type: 'failed', code: 'PROVIDER_FAILED', message: 'Hermes 無法完成這次工作：Resume retains gateway session policy; creation overrides are unsupported on resume.', retryable: false },
      { type: 'failed', code: 'PROVIDER_FAILED', message: 'Hermes 無法完成這次工作：-t/--toolsets differs from this session.', retryable: false },
    ];
    for (const failure of conflicts) {
      const f = fixture({ session: storedSession, committedLineSends: async () => 0,
        events: stagedEvents([failure], [freshStarted, { type: 'completed', finalText: 'ok' }]) });
      await run(f);
      expect(f.runs, failure.message).toHaveLength(2);
      expect(f.runs[0]!.request.resumeSessionId, failure.message).toBe('old-hermes-session');
      expect(f.runs[1]!.request.resumeSessionId, failure.message).toBeUndefined();
      expect(f.completed, failure.message).toEqual(['job-1']);
      expect(f.failed, failure.message).toEqual([]);
    }
  });

  it('does not retry an ordinary provider failure without a resume fingerprint', async () => {
    const f = fixture({ session: storedSession, committedLineSends: async () => 0,
      events: async function* () { yield { type: 'failed', code: 'PROVIDER_FAILED', message: 'Hermes 無法完成這次工作：the local model endpoint refused the request.', retryable: false }; } });
    await run(f);
    expect(f.runs).toHaveLength(1);
    expect(f.failed).toEqual(['job-1']);
    // No self-heal diagnostic, no dead-session clear: the existing failure path is untouched.
    expect(f.diagnostics).toEqual([]);
    expect(f.cleared).toEqual([]);
    expect(f.sessionBinds).toEqual([]);
  });

  it('does not retry a run that carried no resume id (no stored session)', async () => {
    // lookupSession yields null: the request has no resumeSessionId, so even a fingerprint failure is an ordinary failure.
    const f = fixture({ committedLineSends: async () => 0,
      events: async function* () { yield noSessionFoundFailure; } });
    await run(f);
    expect(f.runs).toHaveLength(1);
    expect(f.runs[0]!.request.resumeSessionId).toBeUndefined();
    expect(f.failed).toEqual(['job-1']);
    expect(f.cleared).toEqual([]);
    expect(f.diagnostics).toEqual([]);
  });

  it('ends the job when the retry fails too: exactly two runs, no diagnostic loop', async () => {
    const f = fixture({ session: storedSession, committedLineSends: async () => 0,
      events: stagedEvents([noSessionFoundFailure], [noSessionFoundFailure]) });
    await run(f);
    expect(f.runs).toHaveLength(2);
    expect(f.runs[1]!.request.resumeSessionId).toBeUndefined();
    expect(f.failed).toEqual(['job-1']);
    // The failure of attempt 2 is stored once and marked as after the self-heal attempt; the recovery diagnostic stays at one.
    const failures = f.appended.filter((event): event is FailedAgentEvent => event.type === 'failed');
    expect(failures).toHaveLength(1);
    expect(failures[0]!.detail).toBe('after_self_heal');
    expect(f.diagnostics.map((diagnostic) => [diagnostic.detail, diagnostic.outcome])).toEqual([['hermes_resume_retry', 'recovered']]);
    // The clear before the retry ran once; attempt 2 has no resume id, so nothing is cleared again.
    expect(f.cleared).toHaveLength(1);
    expect(f.sessionBinds).toEqual([]);
  });

  it('clears the dead session once when a committed LINE send forbids the heal, and does not retry', async () => {
    const f = fixture({ session: storedSession, committedLineSends: async () => 1,
      events: async function* () { yield noSessionFoundFailure; } });
    await run(f);
    expect(f.runs).toHaveLength(1);
    expect(f.failed).toEqual(['job-1']);
    // The dead (or policy-conflicting) session is forgotten so the next job starts fresh; no retry happens.
    expect(f.cleared).toEqual([[expect.objectContaining({ accountId: 'a', provider: 'hermes' }), 3, 'old-hermes-session']]);
    expect(f.diagnostics).toEqual([]);
  });
});
