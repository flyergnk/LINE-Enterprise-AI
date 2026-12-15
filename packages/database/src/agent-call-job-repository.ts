import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { findDirectAgentGrant, findPrimaryAdminSender } from './agent-permissions.js';

/** The fixed, neutral prompt of a call job. No text of the call is written into the job. */
export const AGENT_CALL_JOB_PROMPT = '[voice call]';

export interface OpenAgentCallJobInput {
  accountId: string;
  /** The MID of the caller. It is the id of the direct chat of the call. */
  callerMid: string;
  callId: string;
  /** The workspace folder of the job row. The caller may set the real plan folder later with `setWorkspace`. */
  workspacePath: string;
}

/**
 * The call job of an Agent account voice call (agent_jobs.source_type 'call', migration 200): the permission and tool anchor of the call.
 * The row is created in status `running`, so the Agent queue never claims it. The caller is the sender of the job; the permissions and the
 * tools come from the same functions as the text jobs of that sender (resolveJobPolicy). The row holds no call text.
 */
export class AgentCallJobRepository {
  constructor(private readonly pool: Pool) {}

  /**
   * Opens the call job. Gives null when the caller is not the Primary Admin and holds no ACTIVE AGENT_USE grant for the whole account
   * (the job then does not exist, so the call has no tools). Gives the same job for a second open of the same call.
   */
  async open(input: OpenAgentCallJobInput): Promise<{ jobId: string; generation: number } | null> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const chat = { chatType: 'direct' as const, chatId: input.callerMid };
      const admin = await findPrimaryAdminSender(client, input.accountId, input.callerMid, chat);
      const grant = admin ? null : await findDirectAgentGrant(client, input.accountId, input.callerMid);
      if (!admin && !grant) { await client.query('ROLLBACK'); return null; }
      const requestId = `call:${input.callId}`;
      const inserted = await client.query<{ job_id: string }>(
        `INSERT INTO agent_jobs (job_id, account_id, chat_type, chat_id, provider, source_type, source_request_id, source_sender_id, prompt,
           workspace_path, generation, status, started_at, direct_friend_grant_id, direct_friend_grant_version)
         VALUES ($1, $2, 'direct', $3, 'claude', 'call', $4, $5, $6, $7, 0, 'running', clock_timestamp(), $8, $9)
         ON CONFLICT (source_request_id) WHERE source_type = 'call' DO NOTHING
         RETURNING job_id`,
        [randomUUID(), input.accountId, input.callerMid, requestId, input.callerMid, AGENT_CALL_JOB_PROMPT, input.workspacePath,
          grant?.grantId ?? null, grant?.version ?? null]);
      let jobId = inserted.rows[0]?.job_id ?? null;
      if (jobId === null) {
        const existing = (await client.query<{ job_id: string; status: string }>(
          "SELECT job_id, status FROM agent_jobs WHERE source_type = 'call' AND source_request_id = $1", [requestId])).rows[0];
        jobId = existing?.status === 'running' ? existing.job_id : null;
      }
      await client.query('COMMIT');
      return jobId === null ? null : { jobId, generation: 0 };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /** Sets the workspace folder of a running call job (the folder that the job plan gave). */
  async setWorkspace(jobId: string, workspacePath: string): Promise<void> {
    await this.pool.query("UPDATE agent_jobs SET workspace_path = $2, updated_at = clock_timestamp() WHERE job_id = $1 AND source_type = 'call' AND status = 'running'",
      [jobId, workspacePath]);
  }

  /** True while the call job has status `running` (a cancelled, failed or completed job gives false). */
  async isRunning(jobId: string): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1 FROM agent_jobs WHERE job_id = $1 AND source_type = 'call' AND status = 'running'`, [jobId]);
    return (result.rowCount ?? 0) > 0;
  }

  /**
   * Ends the call job one time: `completed` for a normal end, `failed` with the real code (one failed event that holds the code only) for an
   * error. A job that is not running any more stays as it is. Gives true when this call ended the job.
   */
  async finish(jobId: string, outcome: { ok: true } | { ok: false; code: string }): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const updated = await client.query(
        `UPDATE agent_jobs SET status = $2, completed_at = clock_timestamp(), updated_at = clock_timestamp()
         WHERE job_id = $1 AND source_type = 'call' AND status = 'running'`, [jobId, outcome.ok ? 'completed' : 'failed']);
      if (updated.rowCount === 1 && !outcome.ok) {
        const code = outcome.code.replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 80) || 'call_failed';
        await client.query('INSERT INTO agent_events(job_id, event) VALUES ($1, $2::jsonb)',
          [jobId, JSON.stringify({ type: 'failed', code, message: code, retryable: false })]);
      }
      await client.query('COMMIT');
      return updated.rowCount === 1;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}
