// Ports of the LineBridge cases dashboard-chats.test.ts (level preview/apply, default level, stale check, invalid input, write failure),
// dashboard-status.test.ts (stop switch, send-log limits) and pending-send-card.test.ts (decision codes, item view). Fake store only.
import { describe, expect, it, vi } from 'vitest';
import { createOfficialLineUiService, type OfficialLineUiDeps, type OfficialLineUiStore } from './ui-service.js';
import { pendingItemsView, settingChangeCode } from './ui-model.js';

type Row = Awaited<ReturnType<OfficialLineUiStore['listUiChats']>>[number];
const ROWS = (): Row[] => [
  { chatType: 'group', chatId: 'g1', title: 'Group', unreadCount: 2, latestMessageAt: '2026-12-01T00:00:00Z', level: null, isAgentChat: false },
  { chatType: 'direct', chatId: 'd1', title: 'Direct', unreadCount: 0, latestMessageAt: null, level: 'hidden', isAgentChat: false },];

function setup(overrides: Partial<OfficialLineUiStore> = {}, depsOverrides: Partial<OfficialLineUiDeps> = {}) {
  const rows = ROWS();
  const state = { defaultLevel: 'read' as 'hidden' | 'read' | 'confirm' | 'auto', stopped: false };
  const find = (type: string, id: string) => rows.find((row) => row.chatType === type && row.chatId === id) ?? null;
  const listUiSends = vi.fn(async (_input: { limit: number; from?: number; to?: number; chat?: string }) => [] as never[]);
  const store: OfficialLineUiStore = {
    findPrimaryAdminAccountId: async () => 'acc',
    listUiChats: async () => rows.map((row) => ({ ...row })),
    getUiChat: async (_a, type, id) => { const row = find(type, id); return row ? { ...row } : null; },
    setLevel: async (_a, type, id, level) => { find(type, id)!.level = level; },
    clearLevel: async (_a, type, id) => { find(type, id)!.level = null; return true; },
    getDefaultLevel: async () => state.defaultLevel,
    setDefaultLevel: async (level) => { state.defaultLevel = level; },
    isSendStopped: async () => state.stopped,
    setSendStopped: async (stopped) => { state.stopped = stopped; },
    getChatTitle: async () => 'Group',
    listUiSends,
    ...overrides,
  };
  const changes: unknown[] = [];
  const broker = { listPending: vi.fn(() => []), approve: vi.fn(), reject: vi.fn() };
  const service = createOfficialLineUiService({
    store, broker: broker as never, isAccountVerified: async () => true,
    environment: { check: async () => ({ ok: true, version: '9.9.9' }) } as never,
    lock: { runExclusive: async (work: () => Promise<unknown>) => ({ ok: true, value: await work() }) } as never,
    onSettingChanged: (change) => { changes.push(change); }, sendLogLimit: 50, sendLogFilteredLimit: 200, ...depsOverrides });
  return { service, rows, state, changes, broker, listUiSends };
}

describe('official LINE UI service: chat levels', () => {
  it('lists chats with the default level applied', async () => {
    const { service } = setup();
    const result = await service.listChats();
    expect(result.ok && result.value.map((chat) => [chat.chatId, chat.level, chat.levelIsDefault])).toEqual([['g1', 'read', true], ['d1', 'hidden', false]]);
  });

  it('previews without writing, then applies and returns the updated row', async () => {
    const { service, rows, changes } = setup();
    const preview = await service.previewChatLevel({ chatType: 'group', chatId: 'g1', level: 'auto' });
    expect(preview).toEqual({ ok: true, value: { chatType: 'group', chatId: 'g1', title: 'Group', from: 'read', fromDefault: true, to: 'auto', toDefault: false } });
    expect(rows[0]!.level).toBeNull();
    const applied = await service.applyChatLevel({ chatType: 'group', chatId: 'g1', from: 'read', fromDefault: true, to: 'auto', toDefault: false });
    expect(applied.ok && applied.value.level).toBe('auto');
    expect(changes).toEqual([{ kind: 'chat_level', from: 'default', to: 'auto' }]);
  });

  it('does not write when the level changed after the preview', async () => {
    const { service, rows, changes } = setup();
    const result = await service.applyChatLevel({ chatType: 'direct', chatId: 'd1', from: 'read', fromDefault: false, to: 'auto', toDefault: false });
    expect(result).toEqual({ ok: false, code: 'official_line_ui_changed' });
    expect(rows[1]!.level).toBe('hidden');
    expect(changes).toEqual([]);
  });

  it('previews and applies "default", which removes the own level', async () => {
    const { service, rows } = setup();
    const preview = await service.previewChatLevel({ chatType: 'direct', chatId: 'd1', level: 'default' });
    expect(preview.ok && [preview.value.from, preview.value.to, preview.value.toDefault]).toEqual(['hidden', 'read', true]);
    const applied = await service.applyChatLevel({ chatType: 'direct', chatId: 'd1', from: 'hidden', fromDefault: false, to: 'read', toDefault: true });
    expect(applied.ok && applied.value.levelIsDefault).toBe(true);
    expect(rows[1]!.level).toBeNull();
  });

  it('refuses a chat that is not in the DB and invalid input', async () => {
    const { service } = setup();
    expect(await service.previewChatLevel({ chatType: 'group', chatId: 'zz', level: 'read' })).toEqual({ ok: false, code: 'official_line_ui_chat_not_found' });
    expect(await service.previewChatLevel({ chatType: 'nope', chatId: 'g1', level: 'read' })).toEqual({ ok: false, code: 'official_line_ui_invalid_input' });
    expect(await service.previewChatLevel({ chatType: 'group', chatId: 'g1', level: 'super' })).toEqual({ ok: false, code: 'official_line_ui_invalid_input' });
  });

  it('keeps the real lower code of a write failure as the cause', async () => {
    const { service, changes } = setup({ setLevel: async () => { throw Object.assign(new Error('x'), { code: 'ECONNRESET' }); } });
    const result = await service.applyChatLevel({ chatType: 'direct', chatId: 'd1', from: 'hidden', fromDefault: false, to: 'auto', toDefault: false });
    expect(result).toMatchObject({ ok: false, code: 'official_line_ui_write_failed', cause: 'ECONNRESET' });
    expect(changes).toEqual([]);
  });
});

describe('official LINE UI service: default level and stop switch', () => {
  it('does not apply "default" when the default level changed after the preview', async () => {
    const { service, rows, state } = setup();
    state.defaultLevel = 'confirm';
    const result = await service.applyChatLevel({ chatType: 'direct', chatId: 'd1', from: 'hidden', fromDefault: false, to: 'read', toDefault: true });
    expect(result).toEqual({ ok: false, code: 'official_line_ui_changed' });
    expect(rows[1]!.level).toBe('hidden');
  });

  it('counts the chats that follow the default level and applies with a stale check', async () => {
    const { service, state, changes } = setup();
    expect(await service.previewDefaultLevel({ level: 'hidden' })).toEqual({ ok: true, value: { from: 'read', to: 'hidden', affected: 1 } });
    expect(await service.applyDefaultLevel({ from: 'confirm', to: 'hidden' })).toEqual({ ok: false, code: 'official_line_ui_changed' });
    expect(await service.applyDefaultLevel({ from: 'read', to: 'hidden' })).toEqual({ ok: true, value: 'hidden' });
    expect(state.defaultLevel).toBe('hidden');
    expect(changes).toEqual([{ kind: 'default_level', from: 'read', to: 'hidden' }]);
    expect(await service.previewDefaultLevel({ level: 'x' })).toEqual({ ok: false, code: 'official_line_ui_invalid_input' });
  });

  it('turns the stop switch on and off in one step and reports it in the state', async () => {
    const { service, changes } = setup();
    expect(await service.setSendStopped({ stopped: true })).toEqual({ ok: true, value: true });
    const state = await service.getState();
    expect(state.ok && state.value).toEqual({ defaultLevel: 'read', sendStopped: true, hasPrimaryAdmin: true, accountVerified: true });
    expect(await service.setSendStopped({ stopped: 'yes' as never })).toEqual({ ok: false, code: 'official_line_ui_invalid_input' });
    expect(changes).toEqual([{ kind: 'send_stopped', to: true }]);
    expect(settingChangeCode({ kind: 'send_stopped', to: true })).toBe('send_stopped-on');
  });

  it('keeps the real code of a write failure of the stop switch and writes no audit change', async () => {
    const { service, changes } = setup({ setSendStopped: async () => { throw Object.assign(new Error('x'), { code: 'ECONNRESET' }); } });
    expect(await service.setSendStopped({ stopped: true })).toEqual({ ok: false, code: 'official_line_ui_write_failed', cause: 'ECONNRESET' });
    expect(changes).toEqual([]);
  });
});

describe('official LINE UI service: send log and pending', () => {
  it('reads the newest 50, or the newest 200 with a filter', async () => {
    const { service, listUiSends } = setup();
    await service.listSends({});
    await service.listSends({ filter: { from: '2026-12-01T00:00:00.000Z', chat: ' Group ' } });
    expect(listUiSends.mock.calls[0]![0]).toEqual({ limit: 50 });
    expect(listUiSends.mock.calls[1]![0]).toEqual({ limit: 200, from: Date.parse('2026-12-01T00:00:00.000Z'), chat: 'Group' });
    expect(await service.listSends({ filter: { from: 'not a date' } })).toEqual({ ok: false, code: 'official_line_ui_invalid_input' });
  });

  it('passes the broker decision code through unchanged', async () => {
    const { service, broker } = setup();
    broker.approve.mockResolvedValueOnce({ ok: false, code: 'official_line_approval_expired' });
    broker.reject.mockResolvedValueOnce({ ok: true });
    expect(await service.decidePending({ pendingId: 'p', decision: 'approve' })).toEqual({ ok: false, code: 'official_line_approval_expired' });
    expect(await service.decidePending({ pendingId: 'p', decision: 'reject' })).toEqual({ ok: true, value: true });
  });

  it('shows text, the full file path, delete sender and text, and marks an unknown shape', () => {
    expect(pendingItemsView([{ type: 'text', text: 'hi' }, { type: 'file', path: 'C:\\files\\a.pdf' },
      { type: 'delete', messageId: 'm', senderName: 'Amy', text: 'old' }] as never)).toEqual([
      { kind: 'text', text: 'hi' }, { kind: 'file', path: 'C:\\files\\a.pdf' }, { kind: 'delete', senderName: 'Amy', text: 'old' }]);
    expect(pendingItemsView([{ type: 'sticker' }, null, { type: 'file' }] as never)).toEqual([{ kind: 'unknown' }, { kind: 'unknown' }, { kind: 'unknown' }]);
    expect(pendingItemsView('not a list' as never)).toEqual([{ kind: 'unknown' }]);
  });
});
