import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HERMES_TOOLSET_LIMIT } from '@line-agent/contracts';
import { UserToolPolicyRepository, upsertUserToolProfile } from './user-tool-policy-repository.js';
import { createTestDatabase } from './test-database.js';

// Stage 7a: the per-user Hermes tool whitelist registry (user_tool_policies, migration 183). The tests are
// DB-gated like settings-repository.test.ts: they run when TEST_DATABASE_URL is set, and skip otherwise.

const database = process.env.TEST_DATABASE_URL ? describe : describe.skip;

database('user tool policy repository', () => {
  let pool: Awaited<ReturnType<typeof createTestDatabase>>['pool'];
  let close: () => Promise<void>;
  let repository: UserToolPolicyRepository;

  beforeAll(async () => {
    ({ pool, close } = await createTestDatabase());
    repository = new UserToolPolicyRepository(pool);
  });
  afterAll(async () => { await close?.(); });

  it('registers a user with the zero-capability floor and reads the row back', async () => {
    await upsertUserToolProfile(pool, 'U-reg-1', 'Alice');
    const row = await repository.getUserToolPolicy('U-reg-1');
    expect(row).not.toBeNull();
    expect(row!.mid).toBe('U-reg-1');
    expect(row!.displayName).toBe('Alice');
    // The DDL default is the zero-capability floor: an empty list would fall back to full CLI permissions.
    expect(row!.toolsets).toEqual(['todo']);
    expect(row!.firstSeen).toBeInstanceOf(Date);
    expect(row!.updatedAt).toBeInstanceOf(Date);
  });

  it('registers a user with a null display name when the contact is unknown', async () => {
    await upsertUserToolProfile(pool, 'U-reg-2', null);
    const row = await repository.getUserToolPolicy('U-reg-2');
    expect(row!.displayName).toBeNull();
    expect(row!.toolsets).toEqual(['todo']);
  });

  it('keeps an existing toolsets list on re-registration and only refreshes a non-null display name', async () => {
    await repository.setUserToolPolicy('U-conflict', ['terminal', 'todo']);
    await upsertUserToolProfile(pool, 'U-conflict', 'Bob');
    expect((await repository.getUserToolPolicy('U-conflict'))!.toolsets).toEqual(['terminal', 'todo']);
    expect((await repository.getUserToolPolicy('U-conflict'))!.displayName).toBe('Bob');
    // A null name never overwrites a known one.
    await upsertUserToolProfile(pool, 'U-conflict', null);
    expect((await repository.getUserToolPolicy('U-conflict'))!.displayName).toBe('Bob');
    // A fresh non-null name does.
    await upsertUserToolProfile(pool, 'U-conflict', 'Robert');
    expect((await repository.getUserToolPolicy('U-conflict'))!.displayName).toBe('Robert');
  });

  it('writes a validated whitelist and reads it back', async () => {
    await repository.setUserToolPolicy('U-set-1', ['code_execution', 'mcp-agri_data']);
    expect((await repository.getUserToolPolicy('U-set-1'))!.toolsets).toEqual(['code_execution', 'mcp-agri_data']);
  });

  it('rejects whitelist writes that break the contracts pattern or the limit, and stores nothing', async () => {
    await expect(repository.setUserToolPolicy('U-set-bad', [])).rejects.toThrow();
    await expect(repository.setUserToolPolicy('U-set-bad', ['Terminal'])).rejects.toThrow();
    await expect(repository.setUserToolPolicy('U-set-bad', ['tool one'])).rejects.toThrow();
    await expect(repository.setUserToolPolicy('U-set-bad', [''])).rejects.toThrow();
    await expect(repository.setUserToolPolicy('U-set-bad', Array.from({ length: HERMES_TOOLSET_LIMIT + 1 }, (_unused, index) => `tool_${index}`))).rejects.toThrow();
    expect(await repository.getUserToolPolicy('U-set-bad')).toBeNull();
  });

  it('lists every registered user ordered by MID and deletes one row', async () => {
    await upsertUserToolProfile(pool, 'U-list-b', null);
    await upsertUserToolProfile(pool, 'U-list-a', null);
    const mids = (await repository.listUserToolPolicies()).map((row) => row.mid);
    expect(mids).toContain('U-list-a');
    expect(mids).toContain('U-list-b');
    expect(mids).toEqual([...mids].sort());
    expect(await repository.deleteUserToolPolicy('U-list-a')).toBe(true);
    expect(await repository.deleteUserToolPolicy('U-list-a')).toBe(false);
    expect(await repository.getUserToolPolicy('U-list-a')).toBeNull();
  });

  it('enforces the DDL CHECK constraints on direct writes', async () => {
    await expect(pool.query('INSERT INTO user_tool_policies (mid) VALUES ($1)', [''])).rejects.toThrow();
    await expect(pool.query('INSERT INTO user_tool_policies (mid, display_name) VALUES ($1, $2)', ['U-check', ''])).rejects.toThrow();
    // toolsets must stay an array: a bare JSON string is rejected.
    await expect(pool.query('INSERT INTO user_tool_policies (mid, toolsets) VALUES ($1, $2::jsonb)', ['U-check', '"todo"'])).rejects.toThrow();
  });
});