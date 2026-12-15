// Port of the LineBridge listTargetsByExactName cases (tests/unit/mcp-find-chat-window.test.ts) to OfficialLineControlRepository.listChatsByName.
// Fake data only.
import type { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OfficialLineControlRepository } from './official-line-control-repository.js';
import { createTestDatabase } from './test-database.js';

const database = process.env.TEST_DATABASE_URL ? describe : describe.skip;
const ADMIN = 'z-admin';
const FRIEND_MID = `u${'c'.repeat(32)}`;
const TITLE = 'Fake Group';

database('OfficialLineControlRepository.listChatsByName', () => {
  let pool: Pool; let close: () => Promise<void>; let repository: OfficialLineControlRepository;
  beforeEach(async () => {
    ({ pool, close } = await createTestDatabase());
    repository = new OfficialLineControlRepository(pool);
    await pool.query(`INSERT INTO line_accounts(account_id,product_role,own_mid,connection_mode) VALUES($1,'PRIMARY_ADMIN',$2,'EXTERNAL_MONITOR')`, [ADMIN, `u${'b'.repeat(32)}`]);
    await pool.query(`INSERT INTO conversations(account_id,chat_type,chat_id,title) VALUES
      ($1,'group','cgroup1',$2),($1,'direct',$3,''),($1,'direct','__local_agent_room__','Agent Room')`, [ADMIN, TITLE, FRIEND_MID]);
    await pool.query(`INSERT INTO line_contacts(account_id,mid,display_name,nickname) VALUES($1,$2,'Fake Friend','Fake Buddy')`, [ADMIN, FRIEND_MID]);
  });
  afterEach(async () => { await close?.(); });

  it('matches a chat title, or a 1:1 friend nickname or display name, exactly', async () => {
    const chat = (chatType: string, chatId: string) => ({ chatType, chatId });
    expect(await repository.listChatsByName(ADMIN, TITLE)).toEqual([chat('group', 'cgroup1')]);
    expect(await repository.listChatsByName(ADMIN, 'Fake Buddy')).toEqual([chat('direct', FRIEND_MID)]);
    expect(await repository.listChatsByName(ADMIN, 'Fake Friend')).toEqual([chat('direct', FRIEND_MID)]);
    for (const name of ['fake group', 'Fake', 'Fake Group ', 'Agent Room']) expect(await repository.listChatsByName(ADMIN, name)).toEqual([]);
  });

  it('returns every same-name chat', async () => {
    await pool.query(`UPDATE line_contacts SET nickname=$2 WHERE account_id=$1`, [ADMIN, TITLE]);
    expect(await repository.listChatsByName(ADMIN, TITLE)).toEqual([{ chatType: 'direct', chatId: FRIEND_MID }, { chatType: 'group', chatId: 'cgroup1' }]);
  });
});
