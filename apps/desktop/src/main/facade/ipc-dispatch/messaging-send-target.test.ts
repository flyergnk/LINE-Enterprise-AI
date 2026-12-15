// Manual send target policy (sendText path): a send goes only to a chat that has a conversation row, or to a direct user MID
// that is a friend of the account. A refused target returns its own IPC error code and never queues a worker command.
// (Synthetic repository fakes and a fake worker only; no database, no LINE.)
import { describe, expect, it, vi } from 'vitest';
import { handleMessagingRequest, type MessagingDispatchDeps, type MessagingRequest } from './messaging.js';

const ACCOUNT = 'acct-send-target';
const FRIEND_MID = `u${'a'.repeat(32)}`;
const STRANGER_MID = `u${'b'.repeat(32)}`;

interface Harness {
  deps: MessagingDispatchDeps;
  manualSends: Array<Record<string, unknown>>;
  accepted: ReturnType<typeof vi.fn>;
}

/** Deps for one sendText dispatch. getAgentSendTarget mirrors MessageRepository.getAgentSendTarget for the given chat state. */
function harness(options: { rows: Set<string>; friendMids: Set<string> }): Harness {
  const manualSends: Array<Record<string, unknown>> = [];
  const accepted = vi.fn((requestId: string) => ({ type: 'sendText', requestId, ok: true }));
  const failure = vi.fn((requestId: string, code: string, message: string) => ({ type: 'sendText', requestId, ok: false, code, message }));
  const deps = {
    signal: undefined,
    publishSnapshot: () => undefined,
    lineService: () => ({ isAuthenticatedReady: () => true, reactToMessage: async () => ({ ok: true }) }),
    attachmentService: () => ({ storeSentMedia: async () => undefined }),
    supervisor: { runLifecycle: async (fn: () => Promise<unknown>) => fn() },
    accounts: { getAccount: async () => ({ accountId: ACCOUNT, ownMid: 'own-mid', productRole: 'AGENT', mode: 'ACTIVE' }) },
    messages: {
      // The rule of MessageRepository.getAgentSendTarget: an existing row, or a direct user MID that is a friend (no group membership).
      getAgentSendTarget: vi.fn(async (_accountId: string, chatType: string, chatId: string) =>
        options.rows.has(`${chatType}:${chatId}`) ? { accountId: _accountId, chatType, chatId, newDirect: false }
          : chatType === 'direct' && /^u[0-9a-f]{32}$/.test(chatId) && options.friendMids.has(chatId)
            ? { accountId: _accountId, chatType: 'direct' as const, chatId, newDirect: true } : null),
    },
    settings: { setLineAddFriendBasis: async () => undefined, getLineAddFriendBasis: async () => false },
    runtimeSettings: { set: () => undefined },
    canWriteLine: async () => true,
    storeContactRelation: async () => undefined,
    options: {
      workers: {
        binding: async () => ({ accountId: ACCOUNT, workerInstanceId: 'w-1', controlEpoch: 1, mode: 'ACTIVE_CONTROL' }),
        isCurrentManualSendBinding: () => true,
        sendManual: async (command: Record<string, unknown>) => {
          manualSends.push(command);
          return { type: 'sendResult', accountId: ACCOUNT, workerInstanceId: 'w-1', controlEpoch: 1,
            requestId: command.requestId, status: 'sent', messageId: 'm-1', error: null };
        },
      },
    },
    accepted,
    failure,
  } as unknown as MessagingDispatchDeps;
  return { deps, manualSends, accepted };
}

const sendText = (chatType: 'direct' | 'group', chatId: string): MessagingRequest =>
  ({ type: 'sendText', requestId: `req-${chatId}`, accountId: ACCOUNT, chatType, chatId, text: 'hello' }) as MessagingRequest;

describe('manual send target policy', () => {
  it('refuses a direct user MID without a chat that is not a friend with not_friend and queues no worker command', async () => {
    const h = harness({ rows: new Set(), friendMids: new Set() });
    const result = await handleMessagingRequest(sendText('direct', STRANGER_MID), h.deps);
    expect(result).toMatchObject({ ok: false, code: 'not_friend' });
    expect(h.manualSends).toHaveLength(0);
    expect(h.accepted).not.toHaveBeenCalled();
  });

  it('refuses a direct user MID that only shares a group with the account with not_friend (shared groups give no new direct chat)', async () => {
    const h = harness({ rows: new Set(['group:g-team']), friendMids: new Set() });
    const result = await handleMessagingRequest(sendText('direct', STRANGER_MID), h.deps);
    expect(result).toMatchObject({ ok: false, code: 'not_friend' });
    expect(h.manualSends).toHaveLength(0);
    expect(h.accepted).not.toHaveBeenCalled();
  });

  it('refuses a group id without a conversation row with send_target_invalid and queues no worker command', async () => {
    const h = harness({ rows: new Set(), friendMids: new Set() });
    const result = await handleMessagingRequest(sendText('group', `c${'e'.repeat(32)}`), h.deps);
    expect(result).toMatchObject({ ok: false, code: 'send_target_invalid' });
    expect(h.manualSends).toHaveLength(0);
    expect(h.accepted).not.toHaveBeenCalled();
  });

  it('lets a friend MID without a chat through to the worker', async () => {
    const h = harness({ rows: new Set(), friendMids: new Set([FRIEND_MID]) });
    const result = await handleMessagingRequest(sendText('direct', FRIEND_MID), h.deps);
    expect(result).toMatchObject({ ok: true });
    expect(h.manualSends).toHaveLength(1);
    expect(h.accepted).toHaveBeenCalledTimes(1);
  });

  it('lets a chat with an existing conversation row through to the worker', async () => {
    const h = harness({ rows: new Set(['direct:chat-a', 'group:g-team']), friendMids: new Set() });
    expect(await handleMessagingRequest(sendText('direct', 'chat-a'), h.deps)).toMatchObject({ ok: true });
    expect(await handleMessagingRequest(sendText('group', 'g-team'), h.deps)).toMatchObject({ ok: true });
    expect(h.manualSends).toHaveLength(2);
  });
});
