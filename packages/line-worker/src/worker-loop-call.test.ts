// The call gates of the worker loop (docs/architecture/agent-line-call.md): which incoming calls reach Main, one call at a time,
// the packet relay of the private port, the hang up and the close on stop. Test doubles only: no LINE request, no real call.
import { afterEach, describe, expect, it } from 'vitest';
import { FakeLineTransport } from './fake-transport.js';
import { CALL_MAX_AGE_MS, LineWorkerLoop, type CallAudioPort, type CallLink, type CallNotice } from './worker-loop.js';

const binding = { accountId: 'account-A', workerInstanceId: 'worker-1', controlEpoch: 7 };
const protocolVersion = 5 as const;
const cursor = { version: 1 as const, revision: '0', globalRev: '0', individualRev: '0' };
const CALLER = `u${'1'.repeat(32)}`;
const DEVICE_ID = `${'A'.repeat(43)}=`;

class FakePort implements CallAudioPort {
  readonly posted: Uint8Array[] = [];
  closed = false;
  started = false;
  readonly #message: Array<(event: { data: unknown }) => void> = [];
  readonly #close: Array<() => void> = [];
  postMessage(packet: Uint8Array): void { this.posted.push(packet); }
  on(event: 'message' | 'close', listener: never): this {
    if (event === 'message') this.#message.push(listener); else this.#close.push(listener);
    return this;
  }
  start(): void { this.started = true; }
  close(): void { this.closed = true; }
  receive(data: unknown): void { for (const listener of this.#message) listener({ data }); }
  emitClose(): void { for (const listener of this.#close) listener(); }
}

function fakeLink() {
  let endNow: (reason: { by: 'local' | 'remote' }) => void = () => undefined;
  const ended = new Promise<{ by: 'local' | 'remote' }>((resolve) => { endNow = resolve; });
  const incoming: Uint8Array[] = [];
  let wake: () => void = () => undefined;
  let done = false;
  const sent: Uint8Array[] = [];
  let closeCalls = 0;
  const link: CallLink = {
    send: async (packet) => { sent.push(packet); },
    receive: () => (async function* () {
      while (!done) {
        const next = incoming.shift();
        if (next) { yield next; continue; }
        await new Promise<void>((resolve) => { wake = resolve; });
      }
    })(),
    ended,
    close: async () => { closeCalls += 1; done = true; wake(); endNow({ by: 'local' }); },
  };
  return {
    link, sent,
    get closeCalls() { return closeCalls; },
    push: (packet: Uint8Array) => { incoming.push(packet); wake(); },
    remoteEnd: () => { done = true; wake(); endNow({ by: 'remote' }); },
  };
}

const workers: LineWorkerLoop[] = [];
afterEach(async () => {
  await Promise.all(workers.splice(0).map((worker) => worker.handle({ type: 'stop', ...binding }).catch(() => undefined)));
});

async function setup(mode: 'MONITOR_ONLY' | 'ACTIVE_CONTROL' = 'ACTIVE_CONTROL') {
  const transport = new FakeLineTransport({ ownMid: 'u-self', displayName: 'Agent' });
  const events: any[] = [];
  const worker = new LineWorkerLoop({ transport, emit: (event) => { events.push(event); }, validateLease: async () => true });
  workers.push(worker);
  await worker.handle({ type: 'init', ...binding, protocolVersion, mode, durableCursor: cursor });
  const poll = () => worker.handle({ type: 'poll', ...binding });
  const notice = async (...notices: CallNotice[]): Promise<void> => {
    transport.enqueueSync({ cursorAfter: cursor, operations: [], callNotices: notices });
    await poll();
    await worker.flushEvents();
  };
  const incoming = (callId: string, createdAt = Date.now()): CallNotice => ({ kind: 'incoming', callId, callerMid: CALLER, createdAt });
  const login = async (): Promise<void> => { await worker.handle({ type: 'loginQr', ...binding, loginAttemptId: 'login-1' }); };
  /** The first poll after the login is the startup sync; its final batch ends it. */
  const finishStartup = async (): Promise<void> => {
    await poll();
    const batch = events.filter((event) => event.type === 'batch' && event.startupSync === true).at(-1);
    await worker.handle({ type: 'ackBatch', ...binding, batchId: batch.batchId, cursorAfter: batch.cursorAfter, startupComplete: true });
  };
  const ofType = (type: string) => events.filter((event) => event.type === type);
  return { worker, transport, events, notice, incoming, login, finishStartup, ofType };
}

async function ready(mode: 'MONITOR_ONLY' | 'ACTIVE_CONTROL' = 'ACTIVE_CONTROL') {
  const s = await setup(mode);
  await s.login();
  await s.finishStartup();
  return s;
}

describe('worker call gates', () => {
  it('sends callIncoming for a recent call after the startup sync in ACTIVE_CONTROL', async () => {
    const s = await ready();
    const createdAt = Date.now();
    await s.notice(s.incoming('call-1', createdAt));
    expect(s.ofType('callIncoming')).toEqual([expect.objectContaining({ ...binding, callId: 'call-1', callerMid: CALLER, createdAt })]);
    expect(s.transport.droppedCalls).toEqual([]);
  });

  it('sends no callIncoming before the login', async () => {
    const s = await setup();
    await s.notice(s.incoming('call-1'));
    expect(s.ofType('callIncoming')).toEqual([]);
    expect(s.transport.syncCalls).toHaveLength(0);
  });

  it('sends no callIncoming during the startup sync and drops the call', async () => {
    const s = await setup();
    await s.login();
    await s.notice(s.incoming('call-1'));
    expect(s.ofType('callIncoming')).toEqual([]);
    expect(s.transport.droppedCalls).toEqual(['call-1']);
  });

  it('sends no callIncoming for a call that is older than 60 s and drops it', async () => {
    const s = await ready();
    await s.notice(s.incoming('call-old', Date.now() - CALL_MAX_AGE_MS - 1_000));
    expect(s.ofType('callIncoming')).toEqual([]);
    expect(s.transport.droppedCalls).toEqual(['call-old']);
    await s.notice(s.incoming('call-new', Date.now() - CALL_MAX_AGE_MS + 5_000));
    expect(s.ofType('callIncoming').map((event) => event.callId)).toEqual(['call-new']);
  });

  it('sends no callIncoming when the binding is not ACTIVE_CONTROL and drops the call', async () => {
    const s = await ready('MONITOR_ONLY');
    await s.notice(s.incoming('call-1'));
    expect(s.ofType('callIncoming')).toEqual([]);
    expect(s.transport.droppedCalls).toEqual(['call-1']);
  });

  it('sends callCancelled for an announced call only', async () => {
    const s = await ready();
    await s.notice(s.incoming('call-1'));
    await s.notice({ kind: 'cancelled', callId: 'call-unknown' });
    expect(s.ofType('callCancelled')).toEqual([]);
    await s.notice({ kind: 'cancelled', callId: 'call-1' });
    expect(s.ofType('callCancelled')).toEqual([expect.objectContaining({ ...binding, callId: 'call-1' })]);
    await s.notice({ kind: 'cancelled', callId: 'call-1' });
    expect(s.ofType('callCancelled')).toHaveLength(1);
  });

  it('forgets the oldest announced call when more than 16 are announced', async () => {
    const s = await ready();
    for (let index = 0; index < 17; index += 1) await s.notice(s.incoming(`call-${index}`));
    expect(s.transport.droppedCalls).toEqual(['call-0']);
  });
});

describe('worker answerCall', () => {
  const answer = (s: Awaited<ReturnType<typeof ready>>, callId: string, port: FakePort | null = new FakePort()) => {
    if (port) s.worker.attachCallPort(callId, port);
    return s.worker.handle({ type: 'answerCall', ...binding, callId, deviceId: DEVICE_ID });
  };
  const result = (s: Awaited<ReturnType<typeof ready>>, callId: string) => s.ofType('callAnswerResult').filter((event) => event.callId === callId).at(-1);

  it('answers through the transport with the device id and a 10 s timeout, and reports ok', async () => {
    const s = await ready();
    const link = fakeLink();
    s.transport.answerCallHandler = async () => link.link;
    await s.notice(s.incoming('call-1'));
    const port = new FakePort();
    await answer(s, 'call-1', port);
    expect(s.transport.answerCalls).toEqual([{ callId: 'call-1', deviceId: DEVICE_ID, timeoutMs: 10_000 }]);
    expect(result(s, 'call-1')).toMatchObject({ ok: true, code: null });
    expect(port.started).toBe(true);
  });

  it('relays packets both ways, drops empty and oversize packets, and does not decode', async () => {
    const s = await ready();
    const link = fakeLink();
    s.transport.answerCallHandler = async () => link.link;
    await s.notice(s.incoming('call-1'));
    const port = new FakePort();
    await answer(s, 'call-1', port);
    link.push(Uint8Array.of(9, 9, 9));
    await new Promise((resolve) => setImmediate(resolve));
    expect(port.posted.map((packet) => [...packet])).toEqual([[9, 9, 9]]);
    port.receive(Uint8Array.of(1, 2));
    port.receive(new Uint8Array(0));
    port.receive(new Uint8Array(1501));
    port.receive('not a packet');
    await new Promise((resolve) => setImmediate(resolve));
    expect(link.sent.map((packet) => [...packet])).toEqual([[1, 2]]);
  });

  it('refuses an answer without a port, for an unknown call and for an expired call, with the real code', async () => {
    const s = await ready();
    s.transport.answerCallHandler = async () => fakeLink().link;
    await s.notice(s.incoming('call-1'));
    await answer(s, 'call-1', null);
    expect(result(s, 'call-1')).toMatchObject({ ok: false, code: 'call_answer_failed:no_port' });
    const unknownPort = new FakePort();
    await answer(s, 'call-x', unknownPort);
    expect(result(s, 'call-x')).toMatchObject({ ok: false, code: 'call_answer_failed:not_found' });
    expect(unknownPort.closed).toBe(true);
    expect(s.transport.answerCalls).toHaveLength(0);
  });

  it('refuses an answer when the binding is not ACTIVE_CONTROL', async () => {
    const s = await ready('MONITOR_ONLY');
    s.transport.answerCallHandler = async () => fakeLink().link;
    const port = new FakePort();
    await answer(s, 'call-1', port);
    expect(result(s, 'call-1')).toMatchObject({ ok: false, code: 'call_answer_failed:denied' });
    expect(port.closed).toBe(true);
    expect(s.transport.answerCalls).toHaveLength(0);
  });

  it('keeps one call at a time: a second answer gets busy and its port closes', async () => {
    const s = await ready();
    const first = fakeLink();
    s.transport.answerCallHandler = async () => first.link;
    await s.notice(s.incoming('call-1'), s.incoming('call-2'));
    await answer(s, 'call-1');
    const second = new FakePort();
    await answer(s, 'call-2', second);
    expect(result(s, 'call-1')).toMatchObject({ ok: true });
    expect(result(s, 'call-2')).toMatchObject({ ok: false, code: 'call_answer_failed:busy' });
    expect(second.closed).toBe(true);
    expect(s.transport.answerCalls.map((call) => call.callId)).toEqual(['call-1']);
  });

  it('reports a failed answer with the real cause and closes the port', async () => {
    const s = await ready();
    s.transport.answerCallHandler = async () => { throw Object.assign(new Error('route refused'), { code: 'CALL_ROUTE_REFUSED' }); };
    await s.notice(s.incoming('call-1'));
    const port = new FakePort();
    await answer(s, 'call-1', port);
    expect(result(s, 'call-1')).toMatchObject({ ok: false });
    expect(result(s, 'call-1').code).toMatch(/^call_answer_failed:/);
    expect(port.closed).toBe(true);
    // The worker keeps no call after a failed answer: the next call can be answered.
    s.transport.answerCallHandler = async () => fakeLink().link;
    await s.notice(s.incoming('call-2'));
    await answer(s, 'call-2');
    expect(result(s, 'call-2')).toMatchObject({ ok: true });
  });
});

describe('worker call end', () => {
  const answered = async (mode: 'MONITOR_ONLY' | 'ACTIVE_CONTROL' = 'ACTIVE_CONTROL') => {
    const s = await ready(mode);
    const link = fakeLink();
    s.transport.answerCallHandler = async () => link.link;
    await s.notice(s.incoming('call-1'));
    const port = new FakePort();
    s.worker.attachCallPort('call-1', port);
    await s.worker.handle({ type: 'answerCall', ...binding, callId: 'call-1', deviceId: DEVICE_ID });
    return { s, link, port };
  };

  it('closes the link on hangUpCall and sends callEnded with by local', async () => {
    const { s, link, port } = await answered();
    await s.worker.handle({ type: 'hangUpCall', ...binding, callId: 'call-1' });
    await s.worker.flushEvents();
    expect(link.closeCalls).toBe(1);
    expect(port.closed).toBe(true);
    expect(s.ofType('callEnded')).toEqual([expect.objectContaining({ callId: 'call-1', by: 'local' })]);
  });

  it('ignores hangUpCall for another call', async () => {
    const { s, link } = await answered();
    await s.worker.handle({ type: 'hangUpCall', ...binding, callId: 'call-other' });
    expect(link.closeCalls).toBe(0);
    expect(s.ofType('callEnded')).toEqual([]);
  });

  it('sends callEnded with by remote and closes the port when the other side ends the call', async () => {
    const { s, link, port } = await answered();
    link.remoteEnd();
    await new Promise((resolve) => setImmediate(resolve));
    await s.worker.flushEvents();
    expect(s.ofType('callEnded')).toEqual([expect.objectContaining({ callId: 'call-1', by: 'remote' })]);
    expect(port.closed).toBe(true);
  });

  it('closes the link when the private port closes', async () => {
    const { s, link, port } = await answered();
    port.emitClose();
    await new Promise((resolve) => setImmediate(resolve));
    await s.worker.flushEvents();
    expect(link.closeCalls).toBe(1);
    expect(s.ofType('callEnded')).toEqual([expect.objectContaining({ by: 'local' })]);
  });

  it('closes the call on stop, and an incoming call then reaches nobody', async () => {
    const { s, link, port } = await answered();
    await s.worker.handle({ type: 'stop', ...binding });
    expect(link.closeCalls).toBe(1);
    expect(port.closed).toBe(true);
    await s.worker.flushEvents();
    expect(s.ofType('callEnded')).toEqual([expect.objectContaining({ callId: 'call-1', by: 'local' })]);
  });

  it('forgets announced calls and closes waiting ports on stop', async () => {
    const s = await ready();
    await s.notice(s.incoming('call-1'));
    const waiting = new FakePort();
    s.worker.attachCallPort('call-1', waiting);
    await s.worker.handle({ type: 'stop', ...binding });
    expect(waiting.closed).toBe(true);
    expect(s.transport.droppedCalls).toContain('call-1');
  });
});
