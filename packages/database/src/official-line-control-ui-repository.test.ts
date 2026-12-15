// Port of the LineBridge DashboardRepository cases (tests/unit/dashboard-chats.test.ts: list order, one chat, null for a missing chat) and of the
// send-log filter cases of dashboard-status.test.ts, on OfficialLineControlRepository.listUiChats / getUiChat / listUiSends. Fake data only.
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OfficialLineControlRepository } from './official-line-control-repository.js';
import { createTestDatabase } from './test-database.js';

const database = process.env.TEST_DATABASE_URL ? describe : describe.skip;
const ADMIN = 'z-admin';

database('OfficialLineControlRepository UI reads', () => {
  let pool: Pool; let close: () => Promise<void>; let repository: OfficialLineControlRepository;
  beforeEach(async () => {
    ({ pool, close } = await createTestDatabase());
    repository = new OfficialLineControlRepository(pool);
    await pool.query(`INSERT INTO line_accounts(account_id,product_role,own_mid,connection_mode) VALUES($1,'PRIMARY_ADMIN',$2,'EXTERNAL_MONITOR')`, [ADMIN, `u${'b'.repeat(32)}`]);
    await pool.query(`INSERT INTO conversations(account_id,chat_type,chat_id,title,unread_count) VALUES
      ($1,'group','g-old','Old group',0),($1,'group','g-unread','Unread group',3),($1,'group','g-new','New group',0)`, [ADMIN]);
    await pool.query(`INSERT INTO messages(account_id,message_id,event_id,chat_type,chat_id,sender_id,kind,text_content,ingestion_source,occurred_at,raw) VALUES
      ($1,'m1','e1','group','g-old','s','text','a','history','2026-12-01T00:00:00Z','{}'),($1,'m2','e2','group','g-new','s','text','b','history','2026-12-05T00:00:00Z','{}')`, [ADMIN]);
    await pool.query(`INSERT INTO official_line_chat_levels(account_id,chat_type,chat_id,level) VALUES($1,'group','g-new','auto')`, [ADMIN]);
  });
  afterEach(async () => { await close?.(); });

  it('lists chats most unread first, then newest message first', async () => {
    const chats = await repository.listUiChats(ADMIN);
    expect(chats.map((chat) => [chat.chatId, chat.unreadCount, chat.level, chat.latestMessageAt])).toEqual([
      ['g-unread', 3, null, null], ['g-new', 0, 'auto', '2026-12-05T00:00:00.000Z'], ['g-old', 0, null, '2026-12-01T00:00:00.000Z']]);
  });

  it('reads one chat, or null for a chat that is not in the DB', async () => {
    expect((await repository.getUiChat(ADMIN, 'group', 'g-new'))?.level).toBe('auto');
    expect(await repository.getUiChat(ADMIN, 'group', 'missing')).toBeNull();
  });

  it('reads the send log newest first, with the from (inclusive), to (exclusive) and chat title filters', async () => {
    const entry = (chatId: string, status: 'sent' | 'failed') => ({ sendId: randomUUID(), callId: randomUUID(), itemIndex: 0, accountId: ADMIN, chatType: 'group' as const, chatId,
      action: 'send' as const, itemKind: 'text' as const, status, errorCode: null, principalId: 'p', origin: 'ui' as const, targetMessageId: null });
    const first = entry('g-old', 'sent'); const second = entry('g-new', 'failed');
    await repository.insertSend(first); await repository.insertSend(second);
    expect((await repository.listUiSends({ limit: 50 })).map((row) => [row.sendId, row.title])).toEqual([[second.sendId, 'New group'], [first.sendId, 'Old group']]);
    expect((await repository.listUiSends({ limit: 50, chat: 'OLD' })).map((row) => row.sendId)).toEqual([first.sendId]);
    expect(await repository.listUiSends({ limit: 50, to: Date.now() - 3_600_000 })).toEqual([]);
    expect((await repository.listUiSends({ limit: 1 })).length).toBe(1);
    expect((await repository.listUiSends({ limit: 50, from: Date.now() - 3_600_000, to: Date.now() + 3_600_000 })).length).toBe(2);
  });
});
