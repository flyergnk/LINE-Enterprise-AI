// Ports of the cases of LineBridge tests/unit/mcp-find-chat-window.test.ts to the official LINE find flow of this project. Fake data only.
import { describe, expect, it, vi } from 'vitest';
import { OfficialLineFindChatInputSchema } from '@line-agent/contracts';
import type { ChatContentExpectation, ChatWindowFinder } from '../../official-line-uia/index.js';
import { findChatOutput } from '../../mcp/tools/official-line-control.js';
import { createUiaLock } from '../system/uia-lock.js';
import { findChat, type FindChatDeps, type FindChatStore } from './find-chat.js';
import { buildChatContentExpectation, type FindStoredMessage } from './find-expectation.js';

const ACCOUNT = 'acc-primary';
const TITLE = 'Fake Group';
const GROUP = { chatType: 'group', chatId: 'cfake0000000000000000000000000001' };
const OTHER = { chatType: 'direct', chatId: 'ufake0000000000000000000000000002' };
const OPENED = { ok: true as const, title: TITLE, window: 'main' as const, alreadyOpen: false, titleMatch: 'group_suffix', chatKind: 'group',
  contentVerified: true, lineVersion: '9.9.9' };
const message = (text: string, minute: number): FindStoredMessage => ({ direction: 'inbound', senderName: 'Fake Sender', kind: 'text', text, recalled: false,
  occurredAt: `2026-01-01T00:${String(minute).padStart(2, '0')}:00.000Z`, key: { occurredAt: `2026-01-01T00:${String(minute).padStart(2, '0')}:00.000000Z`, messageId: `m${minute}` } });
const EXPECT_CONFIG = { scanLimit: 20, recentTextMessages: 5, plainTextPageSize: 100, plainTextMaxPages: 20, verifyItemCount: 30, listGroupFlag: { direct: false, group: true } };

function fakeStore(): FindChatStore {
  return {
    findPrimaryAdminAccountId: async () => ACCOUNT,
    getChat: async (_a, type, id) => (type === GROUP.chatType && id === GROUP.chatId) || (type === OTHER.chatType && id === OTHER.chatId) ? { title: TITLE } : null,
    isAgentChat: async () => false,
    getLevel: async () => null, getDefaultLevel: async () => 'read', isSendStopped: async () => false,
    listChatsByName: async (_a, title) => title === TITLE ? [OTHER, GROUP] : [],
    listChatMessages: async (_a, input) => input.chatId === GROUP.chatId ? [message('group latest', 2), message('group older', 1)] : [message('direct latest', 3)],
  };
}

function fakeDeps(finderResult: Awaited<ReturnType<ChatWindowFinder['find']>> = OPENED) {
  const find = vi.fn<ChatWindowFinder['find']>(async () => finderResult);
  const deps: FindChatDeps = {
    store: fakeStore(), isAccountVerified: async () => true, rateLimiter: { tryAcquire: () => true }, lock: createUiaLock(),
    environment: { check: async () => ({ ok: true as const, version: '9.9.9', profileVersion: '9.9.9', measured: true, checkpoints: [] }) },
    finder: { find }, config: { expectation: EXPECT_CONFIG, permission: {} },
  };
  return { deps, find };
}
const request = { ...GROUP, title: TITLE, origin: 'ui' as const };
const run = (deps: FindChatDeps) => findChat(deps, request, new AbortController().signal);

describe('official_line_find_chat (ports of the find_chat_window cases)', () => {
  it('rejects missing, blank, too long, unknown-type and extra arguments', () => {
    const bad: Record<string, unknown>[] = [{}, { chatType: 'group', chatId: 'c' }, { chatType: 'group', title: TITLE }, { chatId: 'c', title: TITLE },
      { ...GROUP, title: '' }, { ...GROUP, title: '   ' }, { ...GROUP, title: 'a'.repeat(1001) }, { chatType: 'bogus', chatId: 'c', title: TITLE },
      { ...GROUP, title: TITLE, extra: 1 }, { ...GROUP, title: 5 }];
    for (const args of bad) expect(OfficialLineFindChatInputSchema.safeParse(args).success).toBe(false);
    expect(OfficialLineFindChatInputSchema.safeParse({ ...GROUP, title: TITLE }).success).toBe(true);
  });

  it('returns the opened window without ok, and failures under error', async () => {
    expect(findChatOutput(await run(fakeDeps().deps))).toEqual({ title: TITLE, window: 'main', alreadyOpen: false, titleMatch: 'group_suffix',
      chatKind: 'group', contentVerified: true, lineVersion: '9.9.9' });
    const failed = fakeDeps({ ok: false, code: 'chat_window_ambiguous', cause: 'uia_x', lineVersion: '9.9.9' });
    expect(findChatOutput(await run(failed.deps))).toEqual({ error: { code: 'chat_window_ambiguous', cause: 'uia_x', lineVersion: '9.9.9' } });
  });

  it('passes the expected content for a given chat to the finder', async () => {
    const { deps, find } = fakeDeps();
    await run(deps);
    const call = find.mock.calls[0]!;
    const expectation = call[2] as ChatContentExpectation;
    expect(call[0]).toBe(TITLE);
    expect(expectation.chatType).toBe('group');
    expect(expectation.target).toMatchObject({ kind: 'text', text: 'group latest' });
    expect(expectation.others).toHaveLength(1);
  });

  it('refuses a chat that does not have the name and does not touch LINE', async () => {
    const { deps, find } = fakeDeps();
    expect(await findChat(deps, { ...request, title: 'Other Name' }, new AbortController().signal)).toEqual({ ok: false, code: 'official_line_title_mismatch' });
    expect(find).not.toHaveBeenCalled();
  });

  it('returns null when the target is not one of the chats with exactly this name', async () => {
    const store = { ...fakeStore(), listChatsByName: async () => [OTHER] };
    expect(await buildChatContentExpectation(store, ACCOUNT, TITLE, GROUP, EXPECT_CONFIG)).toBeNull();
  });
});
