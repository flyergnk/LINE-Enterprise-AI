import { HERMES_TOOLSET_LIMIT, HERMES_TOOLSET_NAME_PATTERN } from '@line-agent/contracts';
import type { Pool, PoolClient } from 'pg';

/** The queryable surface shared by the pool and a transaction client (the same shape agent-repository.ts uses). */
type Queryable = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>;

/** One registered user row (user_tool_policies, migration 183). toolsets stays unknown: dispatch re-validates the stored list before using it. */
export interface UserToolPolicyRow {
  mid: string;
  displayName: string | null;
  toolsets: unknown;
  firstSeen: Date;
  updatedAt: Date;
}

interface UserToolPolicyRawRow {
  mid: string;
  display_name: string | null;
  toolsets: unknown;
  first_seen: Date;
  updated_at: Date;
}

const USER_TOOL_POLICY_COLUMNS = 'mid, display_name, toolsets, first_seen, updated_at';

function toUserToolPolicyRow(row: UserToolPolicyRawRow): UserToolPolicyRow {
  return { mid: row.mid, displayName: row.display_name, toolsets: row.toolsets, firstSeen: row.first_seen, updatedAt: row.updated_at };
}

/**
 * Registers one user, or refreshes the display name of an existing one (stage 7a). Called inside the job-insert
 * transaction when a direct-chat LINE message is admitted (message-repository.findOrInsertLineJob). The conflict
 * path only refreshes display_name and updated_at: an existing toolsets list is never touched here — only
 * setUserToolPolicy (the ⑦b admin entry) changes it. A null display name never overwrites a known one (the
 * COALESCE keeps the stored value when the contact lookup came back empty).
 */
export async function upsertUserToolProfile(queryable: Queryable, mid: string, displayName: string | null): Promise<void> {
  await queryable.query(
    `INSERT INTO user_tool_policies (mid, display_name) VALUES ($1, $2)
     ON CONFLICT (mid) DO UPDATE SET display_name = COALESCE(EXCLUDED.display_name, user_tool_policies.display_name), updated_at = now()`,
    [mid, displayName],
  );
}

/** Stage 7a: the per-user Hermes tool whitelist registry (user_tool_policies). */
export class UserToolPolicyRepository {
  constructor(private readonly pool: Pool) {}

  /** Registers one user or refreshes the display name of an existing one (standalone transactional variant: upsertUserToolProfile). */
  async upsertUserToolProfile(mid: string, displayName: string | null): Promise<void> {
    await upsertUserToolProfile(this.pool, mid, displayName);
  }

  /** Every registered user, ordered by MID. */
  async listUserToolPolicies(): Promise<UserToolPolicyRow[]> {
    const result = await this.pool.query<UserToolPolicyRawRow>(
      `SELECT ${USER_TOOL_POLICY_COLUMNS} FROM user_tool_policies ORDER BY mid`,
    );
    return result.rows.map(toUserToolPolicyRow);
  }

  /** The row of one user, or null when the user was never registered. */
  async getUserToolPolicy(mid: string): Promise<UserToolPolicyRow | null> {
    const result = await this.pool.query<UserToolPolicyRawRow>(
      `SELECT ${USER_TOOL_POLICY_COLUMNS} FROM user_tool_policies WHERE mid = $1`,
      [mid],
    );
    const row = result.rows[0];
    return row ? toUserToolPolicyRow(row) : null;
  }

  /**
   * Writes one user's whitelist (the ⑦b admin entry). Validation follows the contracts pattern (name pattern and
   * count limit): a bad list is rejected instead of stored, because a stored bad row would make every dispatch of
   * that user fall back to the global policy. The DDL CHECK (jsonb array) is the structural backstop.
   */
  async setUserToolPolicy(mid: string, toolsets: readonly string[]): Promise<void> {
    if (!Array.isArray(toolsets) || toolsets.length === 0 || toolsets.length > HERMES_TOOLSET_LIMIT) {
      throw new Error('User toolsets must be a non-empty list within the limit');
    }
    if (toolsets.some((name) => typeof name !== 'string' || !HERMES_TOOLSET_NAME_PATTERN.test(name))) {
      throw new Error('Invalid user toolset name');
    }
    await this.pool.query(
      `INSERT INTO user_tool_policies (mid, toolsets) VALUES ($1, $2::jsonb)
       ON CONFLICT (mid) DO UPDATE SET toolsets = EXCLUDED.toolsets, updated_at = now()`,
      [mid, JSON.stringify(toolsets)],
    );
  }

  /** Removes one user's row. Returns true when a row was removed. */
  async deleteUserToolPolicy(mid: string): Promise<boolean> {
    const result = await this.pool.query('DELETE FROM user_tool_policies WHERE mid = $1', [mid]);
    return (result.rowCount ?? 0) > 0;
  }
}