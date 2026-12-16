// Ports of the send_to_target and dispatcher cases of LineBridge tests/unit/send-to-target.test.ts (the permission, result, log, approval and file
// groups), adapted to the official LINE send flow of this project. Fake store, fake UIA parts and a fake log store; no database and no LINE client.
import { describe, expect, it } from 'vitest';
import { OfficialLineSendInputSchema } from '@line-agent/contracts';
import type { ApprovalOutcome } from '../permissions/approval-broker.js';
import { createSendRecheck } from '../permissions/policy.js';
import { createSendLogger, type SendLogRow } from '../system/send-log.js';
import { createSendQueue } from '../system/send-queue.js';
import { createUiaLock } from '../system/uia-lock.js';
import { FAKE_SEND_FILES, INVALID_SEND_INPUTS, SEND_ACCOUNT, SEND_COMMUNITY, SEND_GROUP, SEND_OTHER_TITLE, SEND_PATH, SEND_TEXT, SEND_THREAD, SEND_TITLE,
  mediaResponses, sendItemsOf, textResponses } from '../test-fixtures/send-items-data.js';
import { sendItems, type SendItemsDeps, type SendItemsStore } from './send-items.js';

type Level = 'hidden' | 'read' | 'confirm' | 'auto' | null;
type Window = { ok: true; contentVerified: boolean } | { ok: false; code: string; cause?: string };
interface Options {
  /** The levels that the store returns in order; the last one stays. Default: auto. */
  levels?: Level[];
  /** The stop switch values in order; the last one stays. */
  stopped?: boolean[];
  window?: Window;
  /** The stored chat has no same-name chat after the first expectation read (the name changed while the call waited). */
  dropAfterFirst?: boolean;
  /** A log write with this status throws. */
  failLogStatus?: string;
  approval?: ApprovalOutcome;
  target?: { chatType: string; chatId: string };
  title?: string;
}

const signal = new AbortController().signal;
const { sent1, sent2, unknown } = SEND_TEXT;
const APPROVED: ApprovalOutcome = { outcome: 'approved', id: 'p1' };

function setup(options: Options = {}) {
  const target = options.target ?? SEND_GROUP;
  const levels = [...(options.levels ?? ['auto'])];
  const stopped = [...(options.stopped ?? [false])];
  const next = <T>(list: T[]): T => (list.length > 1 ? list.shift()! : list[0]!);
  let expectationReads = 0;
  const store: SendItemsStore = {
    findPrimaryAdminAccountId: async () => SEND_ACCOUNT,
    getChat: async () => ({ title: SEND_TITLE }),
    isAgentChat: async () => false,
    getLevel: async () => next(levels),
    getDefaultLevel: async () => 'read',
    isSendStopped: async () => next(stopped),
    listChatsByName: async (_account, title) => {
      expectationReads += 1;
      return title === SEND_TITLE && !(options.dropAfterFirst && expectationReads > 1) ? [target] : [];
    },
    listChatMessages: async () => [],
    listMentionCandidates: async () => ({ members: [], selfMid: null }),
  };
  const rows: SendLogRow[] = [];
  const logger = createSendLogger({
    insertSend: async (row) => {
      if (row.status === options.failLogStatus) throw Object.assign(new Error('Fake log failure'), { code: 'ERR_FAKE' });
      rows.push(row);
      return true;
    },
  });
  const approvalRequests: unknown[] = [];
  let current = '';
  const deps: SendItemsDeps = {
    store, isAccountVerified: async () => true, rateLimiter: { tryAcquire: () => true }, lock: createUiaLock(),
    queue: createSendQueue({ minIntervalMs: 0, maxIntervalMs: 0, skipAfterFailure: true }, { delay: async () => undefined }),
    approval: { request: async (request) => { approvalRequests.push(request); return options.approval ?? APPROVED; } },
    logger, newCallId: () => 'call-1',
    inspectFile: (path) => {
      const check = FAKE_SEND_FILES[path]?.check ?? { ok: false as const, code: 'official_line_send_file_invalid' };
      return check.ok ? { ...check, path, sizeBytes: 1 } : { ok: false, code: check.code } as ReturnType<SendItemsDeps['inspectFile']>;
    },
    recheck: createSendRecheck(store, {}),
    environment: { check: async () => ({ ok: true as const, version: '9.9.9', profileVersion: '9.9.9', measured: true, checkpoints: [] }) },
    finder: { find: async () => (options.window ?? { ok: true, contentVerified: false }) as never },
    stateChecker: { check: async () => ({ ok: true, window: 'main', inputFocused: true, lineVersion: null }) as never },
    sendAction: {
      fillText: async (_title: string, text: string) => textResponses(text).fill,
      pressEnter: async (_title: string, text: string) => textResponses(text).enter,
      pressImageEnter: async () => mediaResponses(current).enter,
      // The foreground cannot be read or restored: the result and the log stay the same.
      captureForeground: async () => { throw new Error('fake_foreground_unavailable'); },
      restoreForeground: async () => { throw new Error('fake_restore_failed'); },
    } as never,
    resultChecker: { check: async (_title: string, text: string) => textResponses(text).check, checkMedia: async () => mediaResponses(current).check } as never,
    imagePaster: { pasteImage: async (_title: string, path: string) => { current = path; return mediaResponses(path).paste; } } as never,
    fileSender: { sendFile: async (_title: string, path: string) => { current = path; return mediaResponses(path).dialog; } } as never,
    config: { expectation: { scanLimit: 20, recentTextMessages: 5, plainTextPageSize: 100, plainTextMaxPages: 20, verifyItemCount: 30, listGroupFlag: {} }, permission: {}, callDeadlineMs: 1_380_000 },
  };
  const run = (texts: string[], overrides: { title?: string; target?: { chatType: string; chatId: string } } = {}) =>
    sendItems(deps, { ...(overrides.target ?? target), title: overrides.title ?? options.title ?? SEND_TITLE, items: sendItemsOf(texts), origin: 'ui', principalId: 'internal:ui' }, signal);
  /** Log rows in write order: [kind, status, error code]. */
  const logRows = () => rows.map((row) => [row.itemKind, row.status, row.errorCode]);
  return { run, logRows, approvalRequests };
}

const skipped = (index: number, code = 'official_line_send_queue_skipped') => ({ index, state: 'skipped', code });

describe('official_line_send permission checks (ports of the permission cases)', () => {
  it('denies every item of a read chat, including a chat that has no level, and of a hidden chat; each item is logged as denied', async () => {
    const unset = setup({ levels: [null] });
    expect(await unset.run([sent1, sent2])).toEqual({ ok: true, results: [
      { index: 0, state: 'denied', code: 'official_line_permission_denied' }, { index: 1, state: 'denied', code: 'official_line_permission_denied' }] });
    expect(unset.logRows()).toEqual([['text', 'denied', 'official_line_permission_denied'], ['text', 'denied', 'official_line_permission_denied']]);
    const hidden = setup({ levels: ['hidden'] });
    expect(await hidden.run([sent1])).toEqual({ ok: true, results: [{ index: 0, state: 'denied', code: 'official_line_permission_hidden' }] });
    expect(hidden.logRows()).toEqual([['text', 'denied', 'official_line_permission_hidden']]);
  });

  it('refuses to send while the global stop switch is on, at auto and at confirm, and asks for no approval', async () => {
    for (const level of ['auto', 'confirm'] as const) {
      const ctx = setup({ levels: [level], stopped: [true] });
      expect(await ctx.run([sent1])).toEqual({ ok: true, results: [{ index: 0, state: 'denied', code: 'official_line_send_stopped' }] });
      expect(ctx.approvalRequests).toEqual([]);
      expect(ctx.logRows()).toEqual([['text', 'denied', 'official_line_send_stopped']]);
    }
  });

  it('sends to community and thread chats at auto', async () => {
    for (const target of [SEND_COMMUNITY, SEND_THREAD]) {
      const ctx = setup({ target });
      expect(await ctx.run([sent1])).toEqual({ ok: true, results: [{ index: 0, state: 'sent' }] });
      expect(ctx.logRows()).toEqual([['text', 'sent', null]]);
    }
  });

  it('refuses a title that is not the name of that chat before any approval', async () => {
    const ctx = setup({ levels: ['confirm'] });
    expect(await ctx.run([sent1], { title: SEND_OTHER_TITLE })).toEqual({ ok: false, code: 'official_line_title_mismatch' });
    expect(ctx.approvalRequests).toEqual([]);
    expect(ctx.logRows()).toEqual([]);
  });
});

describe('official_line_send contract (ports of the too-many-items and invalid-input cases)', () => {
  const base = { ...SEND_GROUP, title: SEND_TITLE };
  it('refuses more than 10 items and accepts 10', () => {
    expect(OfficialLineSendInputSchema.safeParse({ ...base, items: sendItemsOf(Array.from({ length: 11 }, () => sent1)) }).success).toBe(false);
    expect(OfficialLineSendInputSchema.safeParse({ ...base, items: sendItemsOf(Array.from({ length: 10 }, () => sent1)) }).success).toBe(true);
  });
  it('refuses invalid arguments (no items, line breaks, other item types, extra fields)', () => {
    for (const { texts, override } of INVALID_SEND_INPUTS) {
      expect(OfficialLineSendInputSchema.safeParse({ ...base, items: sendItemsOf(texts), ...override }).success).toBe(false);
    }
  });
});

describe('official_line_send results and log (ports of the results cases)', () => {
  it('sends every item at auto and logs one row for each', async () => {
    const ctx = setup();
    expect(await ctx.run([sent1, sent2])).toEqual({ ok: true, results: [{ index: 0, state: 'sent' }, { index: 1, state: 'sent' }] });
    expect(ctx.logRows()).toEqual([['text', 'sent', null], ['text', 'sent', null]]);
  });

  it('skips the rest after an unknown item and never resends it', async () => {
    const ctx = setup();
    expect(await ctx.run([sent1, unknown, sent2])).toEqual({ ok: true, results: [
      { index: 0, state: 'sent' }, { index: 1, state: 'unknown', code: 'official_line_send_result_unknown' }, skipped(2)] });
    expect(ctx.logRows()).toEqual([['text', 'sent', null], ['text', 'unknown', 'official_line_send_result_unknown'], ['text', 'skipped', 'official_line_send_queue_skipped']]);
  });

  it('reports the window finder code as failed when the chat cannot be opened, and keeps the lower code in the log', async () => {
    const ctx = setup({ window: { ok: false, code: 'chat_window_ambiguous', cause: 'uia_find_ambiguous' } });
    expect(await ctx.run([sent1, sent2])).toEqual({ ok: true, results: [
      { index: 0, state: 'failed', code: 'chat_window_ambiguous', cause: 'uia_find_ambiguous' }, skipped(1)] });
    expect(ctx.logRows()).toEqual([['text', 'failed', 'chat_window_ambiguous:uia_find_ambiguous'], ['text', 'skipped', 'official_line_send_queue_skipped']]);
  });

  it('does not send an item of an unapproved call when the chat is confirm at send time', async () => {
    const ctx = setup({ levels: ['auto', 'confirm'] });
    expect(await ctx.run([sent1, sent2])).toEqual({ ok: true, results: [{ index: 0, state: 'failed', code: 'official_line_permission_approval_required' }, skipped(1)] });
  });

  it('does not send when the chat is read at send time', async () => {
    const ctx = setup({ levels: ['auto', 'read'] });
    expect(await ctx.run([sent1])).toEqual({ ok: true, results: [{ index: 0, state: 'failed', code: 'official_line_permission_denied' }] });
  });

  it('reports the real results with official_line_send_log_write_failed and the lower code when a result cannot be written', async () => {
    const ctx = setup({ failLogStatus: 'sent' });
    expect(await ctx.run([sent1])).toEqual({ ok: false, code: 'official_line_send_log_write_failed', cause: 'ERR_FAKE', results: [{ index: 0, state: 'sent' }] });
    expect(ctx.logRows()).toEqual([]);
  });

  it('sends one item only when the chat has same-name chats, and marks the rest official_line_same_name_single_item', async () => {
    const ctx = setup({ window: { ok: true, contentVerified: true } });
    expect(await ctx.run([sent1, sent2, sent1])).toEqual({ ok: true, results: [
      { index: 0, state: 'sent' }, skipped(1, 'official_line_same_name_single_item'), skipped(2, 'official_line_same_name_single_item')] });
    expect(ctx.logRows()).toEqual([['text', 'sent', null], ['text', 'skipped', 'official_line_same_name_single_item'], ['text', 'skipped', 'official_line_same_name_single_item']]);
  });

  it('uses the usual skip code when the same-name item itself was not sent', async () => {
    const ctx = setup({ window: { ok: true, contentVerified: true } });
    expect(await ctx.run([unknown, sent1])).toEqual({ ok: true, results: [{ index: 0, state: 'unknown', code: 'official_line_send_result_unknown' }, skipped(1)] });
  });

  it('sends one item normally when the chat has same-name chats', async () => {
    const ctx = setup({ window: { ok: true, contentVerified: true } });
    expect(await ctx.run([sent1])).toEqual({ ok: true, results: [{ index: 0, state: 'sent' }] });
  });

  it('fails each item when the stored chat is no longer one of the chats with this name at send time, and reports a failed write', async () => {
    const changed = setup({ dropAfterFirst: true });
    expect(await changed.run([sent1])).toEqual({ ok: true, results: [{ index: 0, state: 'failed', code: 'official_line_target_not_found' }] });
    expect(changed.logRows()).toEqual([['text', 'failed', 'official_line_target_not_found']]);
    const unlogged = setup({ dropAfterFirst: true, failLogStatus: 'failed' });
    expect(await unlogged.run([sent1])).toEqual({ ok: false, code: 'official_line_send_log_write_failed', cause: 'ERR_FAKE',
      results: [{ index: 0, state: 'failed', code: 'official_line_target_not_found' }] });
  });
});

describe('official_line_send at confirm (ports of the approval cases)', () => {
  it('waits for approval, then sends', async () => {
    const ctx = setup({ levels: ['confirm'], approval: APPROVED });
    expect(await ctx.run([sent1])).toEqual({ ok: true, results: [{ index: 0, state: 'sent' }] });
    expect(ctx.approvalRequests).toHaveLength(1);
    expect(ctx.logRows()).toEqual([['text', 'sent', null]]);
  });

  it('logs each item as rejected after a rejection and sends nothing', async () => {
    const ctx = setup({ levels: ['confirm'], approval: { outcome: 'rejected', id: 'p1', code: 'official_line_approval_rejected' } });
    expect(await ctx.run([sent1, sent2])).toEqual({ ok: true, results: [
      { index: 0, state: 'rejected', code: 'official_line_approval_rejected' }, { index: 1, state: 'rejected', code: 'official_line_approval_rejected' }] });
    expect(ctx.logRows()).toEqual([['text', 'rejected', 'official_line_approval_rejected'], ['text', 'rejected', 'official_line_approval_rejected']]);
  });

  it('does not send an approved call when the stop switch is on at send time', async () => {
    const ctx = setup({ levels: ['confirm'], stopped: [false, true] });
    expect(await ctx.run([sent1, sent2])).toEqual({ ok: true, results: [{ index: 0, state: 'failed', code: 'official_line_send_stopped' }, skipped(1)] });
  });

  it('keeps the lower code of an approval store failure in the result and the log', async () => {
    const ctx = setup({ levels: ['confirm'], approval: { outcome: 'error', code: 'official_line_approval_store_failed', cause: 'ERR_FAKE' } });
    expect(await ctx.run([sent1])).toEqual({ ok: true, results: [{ index: 0, state: 'failed', code: 'official_line_approval_store_failed', cause: 'ERR_FAKE' }] });
    expect(ctx.logRows()).toEqual([['text', 'failed', 'official_line_approval_store_failed:ERR_FAKE']]);
  });

  it('returns official_line_send_log_write_failed with the lower code when a rejection cannot be logged, and sends nothing', async () => {
    const ctx = setup({ levels: ['confirm'], failLogStatus: 'rejected', approval: { outcome: 'rejected', id: 'p1', code: 'official_line_approval_rejected' } });
    expect(await ctx.run([sent1])).toEqual({ ok: false, code: 'official_line_send_log_write_failed', cause: 'ERR_FAKE',
      results: [{ index: 0, state: 'rejected', code: 'official_line_approval_rejected' }] });
    expect(ctx.logRows()).toEqual([]);
  });

});

describe('official_line_send file items (ports of the file cases)', () => {
  it('sends text, an image and a file, and logs the item kind', async () => {
    const ctx = setup();
    expect(await ctx.run([sent1, SEND_PATH.sentPng, SEND_PATH.sentPdf])).toEqual({ ok: true, results: [
      { index: 0, state: 'sent' }, { index: 1, state: 'sent' }, { index: 2, state: 'sent' }] });
    expect(ctx.logRows()).toEqual([['text', 'sent', null], ['image', 'sent', null], ['file', 'sent', null]]);
  });

  it('fails a file that does not pass the file check without touching LINE, and skips the rest', async () => {
    for (const [path, code] of [['C:\\Fake\\blocked.exe', 'official_line_send_file_blocked'], ['C:\\Fake\\huge.zip', 'official_line_send_file_too_large'],
      ['C:\\Fake\\missing.pdf', 'official_line_send_file_invalid']] as const) {
      const ctx = setup({ window: { ok: false, code: 'chat_window_not_found' } });
      expect(await ctx.run([path, sent1])).toEqual({ ok: true, results: [{ index: 0, state: 'failed', code }, skipped(1)] });
      expect(ctx.logRows()).toEqual([['file', 'failed', code], ['text', 'skipped', 'official_line_send_queue_skipped']]);
    }
  });

  it('logs a file item as denied (kind file) when the chat is read', async () => {
    const ctx = setup({ levels: ['read'] });
    expect(await ctx.run([SEND_PATH.sentPdf])).toEqual({ ok: true, results: [{ index: 0, state: 'denied', code: 'official_line_permission_denied' }] });
    expect(ctx.logRows()).toEqual([['file', 'denied', 'official_line_permission_denied']]);
  });

  it('reports a file that the dialog may have sent as unknown and never resends it', async () => {
    const ctx = setup();
    expect(await ctx.run([SEND_PATH.dialogStuck, SEND_PATH.sentPdf])).toEqual({ ok: true, results: [
      { index: 0, state: 'unknown', code: 'file_dialog_stuck', cause: 'uia_file_dialog_stuck' }, skipped(1)] });
  });
});
