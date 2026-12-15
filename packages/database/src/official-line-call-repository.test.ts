// Port of the CallRepository cases of the LineBridge test call-repository.test.ts (call answer of one chat, explicit off, back to default,
// call log newest first, default call answer). Fake data only. The agent config text case has no target: the target has no such setting.
import type { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OfficialLineCallRepository } from './official-line-call-repository.js';
import { createTestDatabase } from './test-database.js';

const database = process.env.TEST_DATABASE_URL ? describe : describe.skip;
const ACCOUNT = 'z-call';
const CALL_CHAT = { chatType: 'direct', chatId: 'u0000000000000000000000000000c001' } as const;
const OTHER_CHAT = { chatType: 'group', chatId: 'c0000000000000000000000000000c002' } as const;

database('OfficialLineCallRepository', () => {
  let pool: Pool; let close: () => Promise<void>; let calls: OfficialLineCallRepository;
  beforeEach(async () => {
    ({ pool, close } = await createTestDatabase());
    calls = new OfficialLineCallRepository(pool);
    await pool.query(`INSERT INTO line_accounts(account_id,product_role,own_mid,connection_mode) VALUES($1,'PRIMARY_ADMIN',$2,'EXTERNAL_MONITOR')`,
      [ACCOUNT, `u${'b'.repeat(32)}`]);
  });
  afterEach(async () => { await close?.(); });

  it('sets the call answer permission for one chat only', async () => {
    await calls.setCallAnswer(ACCOUNT, CALL_CHAT.chatType, CALL_CHAT.chatId, true);
    await calls.setCallAnswer(ACCOUNT, CALL_CHAT.chatType, CALL_CHAT.chatId, true);
    expect({ single: await calls.getCallAnswer(ACCOUNT, CALL_CHAT.chatType, CALL_CHAT.chatId),
      other: await calls.getCallAnswer(ACCOUNT, OTHER_CHAT.chatType, OTHER_CHAT.chatId),
      otherWithDefaultOn: await calls.isCallAnswer(ACCOUNT, OTHER_CHAT.chatType, OTHER_CHAT.chatId, true),
      list: await calls.listCallAnswer(ACCOUNT) })
      .toEqual({ single: true, other: null, otherWithDefaultOn: true, list: [{ chatType: 'direct', chatId: CALL_CHAT.chatId, on: true }] });
  });

  it('keeps an explicit off even when the default is on', async () => {
    await calls.setCallAnswer(ACCOUNT, CALL_CHAT.chatType, CALL_CHAT.chatId, true);
    await calls.setCallAnswer(ACCOUNT, CALL_CHAT.chatType, CALL_CHAT.chatId, false);
    expect({ single: await calls.getCallAnswer(ACCOUNT, CALL_CHAT.chatType, CALL_CHAT.chatId),
      withDefaultOn: await calls.isCallAnswer(ACCOUNT, CALL_CHAT.chatType, CALL_CHAT.chatId, true),
      list: await calls.listCallAnswer(ACCOUNT) })
      .toEqual({ single: false, withDefaultOn: false, list: [{ chatType: 'direct', chatId: CALL_CHAT.chatId, on: false }] });
  });

  it('goes back to the default', async () => {
    await calls.setCallAnswer(ACCOUNT, CALL_CHAT.chatType, CALL_CHAT.chatId, false);
    await calls.setCallAnswer(ACCOUNT, CALL_CHAT.chatType, CALL_CHAT.chatId, null);
    expect({ single: await calls.getCallAnswer(ACCOUNT, CALL_CHAT.chatType, CALL_CHAT.chatId),
      withDefaultOn: await calls.isCallAnswer(ACCOUNT, CALL_CHAT.chatType, CALL_CHAT.chatId, true),
      withDefaultOff: await calls.isCallAnswer(ACCOUNT, CALL_CHAT.chatType, CALL_CHAT.chatId, false),
      list: await calls.listCallAnswer(ACCOUNT) })
      .toEqual({ single: null, withDefaultOn: true, withDefaultOff: false, list: [] });
  });

  it('lists the call log newest first', async () => {
    await calls.appendLog({ accountId: ACCOUNT, callId: 'call-1', ...CALL_CHAT, action: 'answer', result: 'ok' });
    await calls.appendLog({ accountId: ACCOUNT, callId: 'call-1', ...CALL_CHAT, action: 'hang_up', result: 'call_not_active' });
    expect((await calls.listLog(ACCOUNT, 10)).map((row) => ({ callId: row.callId, chatType: row.chatType, chatId: row.chatId, action: row.action,
      result: row.result }))).toEqual([
      { callId: 'call-1', ...CALL_CHAT, action: 'hang_up', result: 'call_not_active' },
      { callId: 'call-1', ...CALL_CHAT, action: 'answer', result: 'ok' }]);
  });

  it('reads back the default call answer (off when never set)', async () => {
    const before = await calls.getDefaultCallAnswer();
    await calls.setDefaultCallAnswer(true);
    const afterOn = await calls.getDefaultCallAnswer();
    await calls.setDefaultCallAnswer(false);
    expect({ before, afterOn, afterOff: await calls.getDefaultCallAnswer() }).toEqual({ before: false, afterOn: true, afterOff: false });
  });
});
