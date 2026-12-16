// The warm call Agent (docs/architecture/agent-line-call.md, 預備通話 Agent).
// While the Agent account call runs on the local route with the Claude provider, one resident Claude process of the Primary Admin call is
// already running: the same arguments, tool policy and system prompt as a call of the Primary Admin (the shared builders of call-agent.ts, so the
// arguments hash is the same). A warm-up turn makes the process connect to the MCP server and cache the system prompt. A call of the
// Primary Admin takes the process over; after every call end a new warm process starts.
// The warm-up turn is not spoken, not counted as a call turn, and written to no chat. The records have fixed codes only.
import { randomUUID } from 'node:crypto';
import type { AgentRunner } from '../agent-service.js';
import { normalizeSpeechText } from '../official-line-call/index.js';
import {
  buildCallRequest, buildCallSystemPrompt, buildCallTurn, failureInfoOf, resolveCallAgentModel,
  type CallJobPlan, type CallJobProvider, type WarmCallPort, type WarmClaim,
} from './call-agent.js';

/** The fixed text of the warm-up turn. It is not caller speech and the reply is dropped. */
export const WARM_PROMPT = 'System start-up check. This is not the caller. Reply with only: OK';
/** The wait before the one retry of a failed start. */
export const WARM_RETRY_MS = 30_000;
/** The wait before a new start after the warm process closed by itself (a policy change, an exit). */
export const WARM_CLOSED_RESTART_MS = 5_000;

/** The resident key of the warm call process: `["call-warm", accountId]` (not a chat resident key, so the chat rules never touch it). */
export function warmCallKey(accountId: string): string {
  return JSON.stringify(['call-warm', accountId]);
}

export interface WarmCallAgentDeps {
  runner: Pick<AgentRunner, 'runResident' | 'resetResident' | 'onResidentClosed'>;
  /** The same call job provider as the real call. */
  job: CallJobProvider;
  provider(): Promise<string>;
  account(): Promise<{ id: string; kind: 'system' | 'managed' } | undefined>;
  /** The settings that the real call reads at its start. */
  voiceSettings(): Promise<{ route: string; callAgentModel: string | null | undefined }>;
  greeting(): Promise<string>;
  persona(): Promise<string>;
  /** The id of the Agent account, or null. */
  agentAccountId(): Promise<string | null>;
  /** The MID of the Primary Admin (the id of the direct chat of his call), or null. */
  primaryAdminMid(): Promise<string | null>;
  /** One stage record outside a call (a fixed code and a fixed info). It never throws into the manager. */
  trace(code: string, info?: string): void;
  retryMs?: number;
  closedRestartMs?: number;
}

type SlotState = 'starting' | 'ready' | 'failed';
interface Slot {
  gen: number;
  key: string;
  accountId: string;
  adminMid: string;
  state: SlotState;
  /** The call job that holds the MCP token while the process warms up; null after the hand-over or the end. */
  job: CallJobPlan | null;
  /** True while this manager ends the process: the close event of the key is no failure. */
  closing: boolean;
  settled: Promise<void>;
  settle(): void;
}

/** The code of a failed event or an error as a bounded identifier. */
const codeText = (value: string): string => value.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 40) || 'unknown';

export class WarmCallAgent implements WarmCallPort {
  private gen = 0;
  private slot: Slot | null = null;
  private stopped = false;
  /** The claim of the call that holds the warm key now; null when no call holds it. */
  private activeClaim: WarmClaim | null = null;
  private retried = false;
  private retryTimer: NodeJS.Timeout | null = null;
  private closedTimer: NodeJS.Timeout | null = null;
  /** The ends and the starts run one after the other. */
  private chain: Promise<void> = Promise.resolve();
  private readonly unsubscribe: (() => void) | null;

  constructor(private readonly deps: WarmCallAgentDeps) {
    const off = deps.runner.onResidentClosed?.((event) => { this.onClosed(event.key); });
    this.unsubscribe = typeof off === 'function' ? off : null;
  }

  /** Starts the warm process (the first start of the service). It never throws. */
  start(): void {
    this.retried = false;
    this.restart();
  }

  /** A setting changed (the model, the route, the provider, the greeting, the policy): the process is replaced. A call that holds it keeps it until it ends. */
  refresh(): void {
    if (this.stopped) return;
    this.retried = false;
    if (this.activeClaim) return;
    this.restart();
  }

  /** Ends the warm process and the manager. A call that holds the process ends it by itself. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.gen += 1;
    this.clearTimers();
    try { this.unsubscribe?.(); } catch { /* ignore */ }
    if (!this.activeClaim) this.killNow();
    this.chain = this.chain.then(() => this.activeClaim ? this.dropJob() : this.teardown()).catch(() => undefined);
    await this.chain;
  }

  claim(identity: { accountId: string; chatId: string }): WarmClaim | null {
    const slot = this.slot;
    if (this.stopped || this.activeClaim || !slot || slot.closing || slot.state === 'failed') return null;
    if (identity.accountId !== slot.accountId || identity.chatId !== slot.adminMid) return null;
    this.clearTimers();
    const claim: WarmClaim = { key: slot.key, settled: slot.settled, adopted: () => { this.adopt(slot); } };
    this.activeClaim = claim;
    return claim;
  }

  callEnded(after?: Promise<unknown>, claim?: WarmClaim | null): void {
    if (this.stopped) return;
    // A call that did not hold the process ends while another call holds it: that call restarts the process when it ends.
    if (this.activeClaim && claim !== this.activeClaim) return;
    this.activeClaim = null;
    this.retried = false;
    // A call that did not hold the warm process (a non-admin caller, a cold path) leaves a ready or starting warm process as it is.
    const slot = this.slot;
    if (!claim && slot && !slot.closing && slot.state !== 'failed') return;
    this.restart(after);
  }

  /** The call job took over the MCP token of the warm key: the job of the warm-up ends and leaves the token. */
  private adopt(slot: Slot): void {
    const job = slot.job;
    if (!job) return;
    slot.job = null;
    try { job.detach?.(); } catch { /* ignore */ }
    void job.finish({ ok: true }).catch(() => undefined);
  }

  private clearTimers(): void {
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    if (this.closedTimer) { clearTimeout(this.closedTimer); this.closedTimer = null; }
  }

  /** Kills the process of the current slot at once (a running warm-up turn ends). */
  private killNow(): void {
    const slot = this.slot;
    if (!slot) return;
    slot.closing = true;
    try { this.deps.runner.resetResident?.(slot.key); } catch { /* ignore */ }
  }

  /** Ends the old process and its job, then starts a new one. `after` is the end of the job of the call that held the key. */
  private restart(after?: Promise<unknown>): void {
    this.gen += 1;
    const gen = this.gen;
    this.clearTimers();
    if (!this.activeClaim) this.killNow();
    this.chain = this.chain.then(async () => {
      if (after) await after.catch(() => undefined);
      if (this.activeClaim) return;
      await this.teardown();
      if (this.stopped || gen !== this.gen) return;
      await this.run(gen);
    }).catch(() => { this.trace('voice_agent_failed:warm_internal', 'stage:warm'); });
  }

  /** The slot ends: the process is killed and the job ends. The token of the key is released by the close event of the process. */
  private async teardown(): Promise<void> {
    const slot = this.slot;
    this.slot = null;
    if (!slot) return;
    slot.closing = true;
    try { this.deps.runner.resetResident?.(slot.key); } catch { /* ignore */ }
    slot.settle();
    await this.dropJob(slot);
  }

  private async dropJob(slot: Slot | null = this.slot): Promise<void> {
    const job = slot?.job ?? null;
    if (!slot || !job) return;
    slot.job = null;
    try { job.detach?.(); } catch { /* ignore */ }
    await job.finish({ ok: true }).catch(() => undefined);
  }

  private trace(code: string, info?: string): void {
    try { this.deps.trace(code, info); } catch { /* the record is an observer */ }
  }

  /** The process closed by itself (a stale mark after a policy change, an exit). A new one starts after a short wait. */
  private onClosed(key: string): void {
    const slot = this.slot;
    if (!slot || slot.key !== key || slot.closing || this.activeClaim || this.stopped || slot.state !== 'ready') return;
    slot.state = 'failed';
    if (this.closedTimer) clearTimeout(this.closedTimer);
    this.closedTimer = setTimeout(() => { this.closedTimer = null; this.restart(); }, this.deps.closedRestartMs ?? WARM_CLOSED_RESTART_MS);
    this.closedTimer.unref();
  }

  /** One start: the checks, the call job, the warm-up turn. */
  private async run(gen: number): Promise<void> {
    const { deps } = this;
    const startedAt = Date.now();
    const current = (): boolean => !this.stopped && gen === this.gen;
    let slot: Slot | null = null;
    let endFailed: ((code: string, detail?: string) => Promise<void>) | null = null;
    try {
      const settings = await deps.voiceSettings();
      if (settings.route !== 'local' || (await deps.provider()) !== 'claude' || typeof deps.runner.runResident !== 'function') return;
      const [accountId, adminMid] = [await deps.agentAccountId(), await deps.primaryAdminMid()];
      if (!accountId || !adminMid) return;
      const account = await deps.account();
      const persona = await deps.persona().catch(() => '');
      // The greeting as the route reads it: a greeting that is empty after the normalization is dropped (the prompt then has none).
      let greeting = (await deps.greeting().catch(() => '')).trim();
      if (greeting !== '' && normalizeSpeechText(greeting) === '') greeting = '';
      if (!current()) return;
      let resolveSettled: () => void = () => undefined;
      const settled = new Promise<void>((resolve) => { resolveSettled = resolve; });
      const created: Slot = { gen, key: warmCallKey(accountId), accountId, adminMid, state: 'starting', job: null, closing: false, settled, settle: resolveSettled };
      slot = created;
      this.slot = created;
      const failedWith = async (code: string, detail?: string): Promise<void> => {
        created.state = 'failed';
        created.closing = true;
        try { deps.runner.resetResident?.(created.key); } catch { /* ignore */ }
        const job = created.job;
        created.job = null;
        if (job) { try { job.detach?.(); } catch { /* ignore */ } await job.finish({ ok: false, code: codeText(code) }).catch(() => undefined); }
        if (this.slot === created) this.slot = null;
        if (!current()) return;
        this.trace(code.slice(0, 67), `stage:warm${detail ? `:${detail}` : ''}`.slice(0, 64));
        // One retry after a wait, unless a call holds the process now. A later setting change or call end starts again.
        if (!this.retried && !this.activeClaim) {
          this.retried = true;
          this.retryTimer = setTimeout(() => { this.retryTimer = null; this.restart(); }, deps.retryMs ?? WARM_RETRY_MS);
          this.retryTimer.unref();
        }
      };
      endFailed = failedWith;
      let job: CallJobPlan | null;
      try { job = await deps.job.open({ accountId, chatId: adminMid, callId: `warm-${randomUUID()}` }); }
      catch { await failedWith('voice_agent_job_failed'); return; }
      if (!job) { await failedWith('warm_job_unavailable'); return; }
      const plan: CallJobPlan = job;
      created.job = plan;
      if (!current() || created.closing) return;
      const model = resolveCallAgentModel(settings.callAgentModel);
      const systemPrompt = buildCallSystemPrompt(persona, greeting, plan);
      const request = buildCallRequest({ job: plan, accountId, chatId: adminMid, callId: 'warm', account, workspacePath: plan.workspacePath, prompt: WARM_PROMPT });
      // The warm process needs its MCP token: a failed bind is a failed start (the real call would find no token to take over).
      const bind: { code: string | null } = { code: null };
      const turn = buildCallTurn({ key: created.key, systemPrompt, model, job: plan, bindMcp: (fresh) => {
        const bound = plan.bind(created.key, fresh);
        if (bound === null && fresh) bind.code = plan.bindCode() ?? 'bind_failed';
        return bound;
      } });
      let outcome: { ok: true } | { ok: false; code: string; detail?: string } | null = null;
      try {
        for await (const event of deps.runner.runResident!(request, turn)) {
          if (event.type === 'completed') { outcome = { ok: true }; break; }
          if (event.type === 'failed') {
            const info = failureInfoOf(event.detail);
            outcome = { ok: false, code: `voice_agent_failed:${codeText(event.code)}`, ...(info ? { detail: info } : {}) };
            break;
          }
          if (event.type === 'cancelled') { outcome = { ok: false, code: 'voice_agent_aborted' }; break; }
        }
      } catch { outcome = { ok: false, code: 'voice_agent_failed:warm_error' }; }
      // The process was ended by a setting change, a stop or a hand-over race while the turn ran: no record.
      if (!current() || created.closing) return;
      if (bind.code !== null) { await failedWith('voice_agent_tools_unavailable', codeText(bind.code).slice(0, 30)); return; }
      if (outcome === null || !outcome.ok) { await failedWith(outcome?.code ?? 'voice_agent_failed:no_result', outcome?.detail); return; }
      // The warm-up turn ended: the CLI has listed the tools (the tool list is complete in the process). The warm job ends now, so no job row runs while
      // the process is idle (the quit of the app waits for running jobs). The token stays on the key, unbound; a call job rebinds it at the hand-over.
      const warmJob = created.job;
      created.job = null;
      if (warmJob) {
        try { warmJob.detach?.(); } catch { /* ignore */ }
        await warmJob.finish({ ok: true }).catch(() => undefined);
      }
      if (!current() || created.closing) return;
      created.state = 'ready';
      this.retried = false;
      this.trace('voice_agent_warm_ready', `ms:${Date.now() - startedAt}`);
    } catch {
      // The same path as any failed start: the process ends, the warm job ends with the code (no running job row), the trace and the one retry.
      if (slot && endFailed && !slot.closing && slot.state === 'starting') await endFailed('voice_agent_failed:warm_error').catch(() => undefined);
    } finally {
      slot?.settle();
    }
  }
}
