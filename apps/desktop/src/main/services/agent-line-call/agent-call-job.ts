// The call job of an Agent account voice call (docs/architecture/agent-line-call.md section 1).
// One agent_jobs row of source type `call` is the permission and tool anchor of one call. The permissions, the tool policy, the workspace and the
// MCP capability come from the same functions as the text jobs of the caller: AgentJobEnvironment.prepare (resolveJobPolicy and deriveToolPolicy)
// and the internal MCP launcher. The row holds no call text. The Agent queue never claims it: the row is created in status `running`.
import type { AgentCallJobRepository } from '@line-agent/database';
import { toolApprovalMode } from '@line-agent/contracts';
import { approvalSessionKey, type InternalMcpLauncher } from '../agent-service.js';
import type { AgentJobEnvironment } from '../agent-job-environment.js';
import type { CallJobPlan, CallJobProvider } from '../official-line-call-voice/call-agent.js';

export interface AgentCallJobDeps {
  jobs: Pick<AgentCallJobRepository, 'open' | 'setWorkspace' | 'finish' | 'isRunning'>;
  environment: Pick<AgentJobEnvironment, 'prepare' | 'finish'>;
  /** The launcher is read at each open: it exists after the MCP service starts. */
  launcher(): Pick<InternalMcpLauncher, 'endpoint' | 'skill' | 'bindResident' | 'releaseResident' | 'release'> | null;
  /** The waits between the tries to end the job (default 1 s, 2 s). */
  retryDelaysMs?: readonly number[];
  /** The workspace folder that the job row holds until the job plan gives the real folder. */
  workspacePath(): Promise<string>;
  /** The identity block of the job (the Agent, the administrator and the chat of the caller), or null. */
  identityBlock(identity: { accountId: string; chatId: string; jobId: string }): Promise<string | null>;
  /** A bounded machine slug of a failure (codes only). */
  onFailure(slug: string, error?: unknown): void;
}

/** Creates the provider of the call jobs of the Agent account call. */
export function createAgentCallJobProvider(deps: AgentCallJobDeps): CallJobProvider {
  return {
    open: async ({ accountId, chatId, callId }): Promise<CallJobPlan | null> => {
      const launcher = deps.launcher();
      const mcpEndpoint = launcher?.endpoint?.() ?? null;
      // Without the internal MCP server a call has no tools and needs no job.
      if (!launcher || !mcpEndpoint) return null;
      const opened = await deps.jobs.open({ accountId, callerMid: chatId, callId, workspacePath: await deps.workspacePath() });
      if (!opened) return null;
      const { jobId } = opened;
      let ended = false;
      let finishing: Promise<void> | null = null;
      let boundKey: string | null = null;
      let bindCode: string | null = null;
      const delays = deps.retryDelaysMs ?? [1000, 2000];
      const endJob = async (outcome: { ok: true } | { ok: false; code: string }): Promise<void> => {
        // Three tries. `ended` is set after the job row is written. After the last failure the code is traced and the start recovery of the app
        // marks the row `interrupted`.
        for (let attempt = 0; ; attempt += 1) {
          try { await deps.jobs.finish(jobId, outcome); ended = true; break; }
          catch (error) {
            if (attempt >= delays.length) { deps.onFailure('agent_call:job_finish_failed', error); ended = true; break; }
            await new Promise<void>((resolve) => { setTimeout(resolve, delays[attempt]); });
          }
        }
        if (boundKey !== null) { try { launcher.releaseResident?.(boundKey); } catch (error) { deps.onFailure('agent_call:job_release_failed', error); } }
        try { await deps.environment.finish?.(jobId); } catch (error) { deps.onFailure('agent_call:job_environment_finish_failed', error); }
      };
      const finish = (outcome: { ok: true } | { ok: false; code: string }): Promise<void> => {
        if (ended) return Promise.resolve();
        finishing ??= endJob(outcome);
        return finishing;
      };
      try {
        const plan = await deps.environment.prepare(jobId);
        if (!plan.ok) { await finish({ ok: false, code: plan.code }); return null; }
        await deps.jobs.setWorkspace(jobId, plan.workspacePath);
        const skill = await launcher.skill().catch(() => null);
        const identityBlock = await deps.identityBlock({ accountId, chatId, jobId }).catch(() => null);
        return {
          jobId, workspacePath: plan.workspacePath, tools: plan.tools, ...(plan.extensions ? { extensions: plan.extensions } : {}),
          mcpEndpoint, skill, identityBlock, finish,
          // The job gives up the token slot but not the token: the slot of the key stays (idle, unbound) and `finish` does not release it.
          detach: () => {
            boundKey = null;
            try { launcher.release?.(jobId); } catch (error) { deps.onFailure('agent_call:job_release_failed', error); }
          },
          isRunning: () => deps.jobs.isRunning(jobId),
          bindCode: () => bindCode,
          bind: (residentKey, fresh) => {
            try {
              // The approval binding is built as for a text job of a direct chat: the mode comes from the tool policy and the session key from the
              // chat. Only the mode `policy` (a member) is answered by the app from the current permissions without a card. A card mode has
              // no approver in a call, so it gets no binding: every approval request is refused.
              const mode = toolApprovalMode(plan.tools);
              const approval = mode === 'policy'
                ? { sessionKey: approvalSessionKey({ kind: 'call', accountId, chatType: 'direct', chatId }, 0), workspaceRoot: plan.workspacePath, mode } : null;
              const bound = launcher.bindResident?.({ residentKey, fresh, jobId, accountId, generation: opened.generation, approval }) ?? null;
              if (bound === null) { bindCode = 'capability_unavailable'; return null; }
              boundKey = residentKey;
              return 'rebound' in bound ? 'rebound' : { token: bound.token };
            } catch (error) {
              bindCode = `bind_failed:${(error instanceof Error ? error.message : 'error').replace(/[^A-Za-z0-9_]/g, '_').slice(0, 30)}`;
              deps.onFailure('agent_call:job_bind_failed', error);
              return null;
            }
          },
        };
      } catch (error) {
        await finish({ ok: false, code: 'call_job_prepare_failed' });
        throw error;
      }
    },
  };
}
