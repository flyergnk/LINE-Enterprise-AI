// Ports of the cases of LineBridge tests/unit/delete-message.test.ts that belong to the dispatcher: the input check, the log text, isChatTabInactive
// and the delete item of the approval card. The other cases of that file (action codes, search query, expected Names, neighbours, permission)
// are in official-line-uia/act/delete-action.test.ts and permissions/policy.test.ts. Fake store, fake log store, no database and no LINE client.
import { describe, expect, it } from 'vitest';
import { OfficialLineDeleteMessageInputSchema } from '@line-agent/contracts';
import { DELETE_NAME_FORMAT } from '../../official-line-uia/test-fixtures/delete-message-data.js';
import type { ApprovalOutcome } from '../permissions/approval-broker.js';
import { createSendLogger, type SendLogRow } from '../system/send-log.js';
import { createSendQueue } from '../system/send-queue.js';
import { createUiaLock } from '../system/uia-lock.js';
import { CHAT_TAB_INACTIVE_CASES, DELETE_ACCOUNT, DELETE_COMMUNITY_ID, DELETE_MESSAGES, DELETE_TITLE, PARSE_DELETE_CASES,
  PENDING_DELETE_ITEMS_CASES } from '../test-fixtures/delete-message-data.js';
import { deleteMessage, isChatTabInactive, type DeleteMessageDeps } from './delete-message.js';

const signal = new AbortController().signal;
const REJECTED: ApprovalOutcome = { outcome: 'rejected', id: 'p1', code: 'official_line_approval_rejected' };

/** A dispatcher that stops at the approval (the level is confirm and the user rejects): the lookup, the permission and the approval card run. */
function setup(messageKey: keyof typeof DELETE_MESSAGES) {
  const message = DELETE_MESSAGES[messageKey];
  const row = { direction: message.direction, senderName: message.senderName, kind: 'text', text: message.text, recalled: false,
    occurredAt: '2026-01-02T12:30:00.000Z', key: { occurredAt: '2026-01-02T12:30:00.000000Z', messageId: message.id } };
  const rows: SendLogRow[] = [];
  const approvalRequests: Array<{ action: string; items: readonly unknown[] }> = [];
  const deps: DeleteMessageDeps = {
    store: {
      findPrimaryAdminAccountId: async () => DELETE_ACCOUNT,
      getChat: async () => ({ title: DELETE_TITLE }),
      isAgentChat: async () => false,
      getLevel: async () => 'confirm',
      getDefaultLevel: async () => 'read',
      isSendStopped: async () => false,
      listChatsByName: async () => [{ chatType: 'community', chatId: DELETE_COMMUNITY_ID }],
      listChatMessages: async (_account, input) => (input.after ? [] : [row]),
      listReplyTargets: async () => new Map(),
    },
    isAccountVerified: async () => true, rateLimiter: { tryAcquire: () => true }, lock: createUiaLock(),
    queue: createSendQueue({ minIntervalMs: 0, maxIntervalMs: 0, skipAfterFailure: true }, { delay: async () => undefined }),
    approval: { request: async (request) => { approvalRequests.push({ action: request.action, items: request.items }); return REJECTED; } },
    logger: createSendLogger({ insertSend: async (entry) => { rows.push(entry); return true; } }),
    newCallId: () => 'call-1',
    recheck: async () => null,
    environment: {} as never, finder: {} as never, deleteAction: {} as never,
    config: { lookup: { pageSize: 100, maxPages: 10, format: DELETE_NAME_FORMAT,
      expectation: { scanLimit: 20, recentTextMessages: 5, plainTextPageSize: 100, plainTextMaxPages: 20, verifyItemCount: 30, listGroupFlag: {} } },
      permission: { deletableChatTypes: ['community'] }, callDeadlineMs: 1_380_000 },
  };
  const run = () => deleteMessage(deps, { title: DELETE_TITLE, chatType: 'community', chatId: DELETE_COMMUNITY_ID, messageId: message.id, origin: 'ui',
    principalId: 'internal:ui' }, signal);
  return { run, rows, approvalRequests };
}

describe('delete_message', () => {
  it.each(PARSE_DELETE_CASES)('checks the input %j', async (args, expected) => {
    const parsed = OfficialLineDeleteMessageInputSchema.safeParse(args);
    if (expected === 'invalid_input') { expect(parsed.success).toBe(false); return; }
    expect(parsed.success).toBe(true);
    if (expected === 'chat_type_unsupported') {
      // The dispatcher refuses a chat type that is not a community before any other step (the dependencies are not used).
      expect(await deleteMessage({} as never, { ...(parsed.data as { title: string; chatType: string; chatId: string; messageId: string }), origin: 'ui',
        principalId: 'internal:ui' }, signal)).toEqual({ ok: false, code: 'official_line_delete_chat_type_unsupported' });
    }
  });

  it('logs only the message id', async () => {
    const ctx = setup('other');
    expect(await ctx.run()).toEqual({ ok: false, state: 'rejected', code: 'official_line_approval_rejected' });
    expect(ctx.rows).toHaveLength(1);
    expect(ctx.rows[0]).toMatchObject({ action: 'delete', itemKind: 'delete', targetMessageId: DELETE_MESSAGES.other.id, status: 'rejected' });
    expect(JSON.stringify(ctx.rows[0])).not.toContain(DELETE_MESSAGES.other.text);
  });

  it.each(CHAT_TAB_INACTIVE_CASES)('chat tab inactive %j', (failure, expected) => {
    expect(isChatTabInactive(failure)).toEqual(expected);
  });

  it.each(PENDING_DELETE_ITEMS_CASES)('shows the delete item of a %s message on the approval card', async (messageKey, expected) => {
    const ctx = setup(messageKey);
    await ctx.run();
    expect(ctx.approvalRequests).toEqual([{ action: 'delete', items: [expected] }]);
  });
});
