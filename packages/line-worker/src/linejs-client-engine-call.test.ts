// Call parsing of the linejs client engine (docs/architecture/agent-line-call.md): NOTIFIED_RECEIVED_CALL and CANCEL_CALL from the
// operation stream, 1:1 audio only, at most 8 stored calls, 60 s, and `answerCall` through linejs `client.call.answerIncoming`.
// No request leaves the test: the listener and `answerIncoming` are replaced, and the fetch of the engine is never used for a call.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BaseClient } from '@evex/linejs/base';
import { createLinejsClientEngine } from './linejs-client-engine.js';

const lease = { accountId: 'account-A', workerInstanceId: 'worker-1', controlEpoch: 7 };
const OWN = `u${'a'.repeat(32)}`;
const CALLER = `u${'b'.repeat(32)}`;
const OTHER = `u${'d'.repeat(32)}`;
const TOKEN = 'opaque-test-token';
const cursor = { version: 1 as const, revision: '10', globalRev: '20', individualRev: '30' };
const thrift = new BaseClient({ device: 'DESKTOPWIN' }).thrift;
const MPKEY = Buffer.from(Uint8Array.of(2, ...new Array<number>(32).fill(7))).toString('base64');

async function thriftProtocols() { return (await import('@evex/linejs/thrift')).Protocols; }

async function engineWithProfile() {
  const Protocols = await thriftProtocols();
  const fetch = async (): Promise<Response> => {
    const body = Buffer.from(thrift.writeThrift([[12, 0, [[11, 1, OWN], [11, 20, 'Agent']]]] as never, 'getProfile', Protocols[4]!));
    body[1] = 0x41;
    return new Response(body);
  };
  const instance = createLinejsClientEngine({ ...lease, mode: 'ACTIVE_CONTROL', fetch, syncWaitMs: 2_000 });
  await instance.installSecrets({ token: TOKEN, qrCert: 'cert', e2eeStorage: {} });
  await instance.loginToken(TOKEN);
  return instance;
}

async function listening() {
  const { Polling } = await import(new URL('../../../node_modules/@evex/linejs/base/polling/mod.js', import.meta.url).href) as {
    Polling: { prototype: { initLegyPusher: (...args: any[]) => Promise<void> } };
  };
  const state: { base?: BaseClient } = {};
  vi.spyOn(Polling.prototype, 'initLegyPusher').mockImplementation(async function (this: { client: BaseClient }) { state.base = this.client; });
  return state;
}

/** One incoming call operation as the linejs stream gives it (a 1:1 audio call unless `group` is set). */
function incomingOperation(callId: string, options: { createdTime?: number; callerMid?: string; group?: boolean; revision?: number } = {}) {
  const param3 = JSON.stringify({ k: 'CA', n: `tok-${callId}`, vs: callId, vfz: 'zone-a', vtz: 'zone-b', h: '203.0.113.5', p: 9000,
    vc: JSON.stringify({ mpkey: MPKEY }), ...(options.group ? { g: 'group-1' } : {}) });
  return { revision: options.revision ?? 1, type: 'NOTIFIED_RECEIVED_CALL', param1: options.callerMid ?? CALLER, param2: `tok-${callId}`, param3,
    createdTime: options.createdTime ?? Date.now() };
}
const cancelOperation = (param1: string, param2 = '', revision = 1) => ({ revision, type: 'CANCEL_CALL', param1, param2 });

/** Feeds the operations to the stream and reads them with one `sync` call. */
async function receive(instance: Awaited<ReturnType<typeof engineWithProfile>>, state: Awaited<ReturnType<typeof listening>>, operations: unknown[]) {
  const pending = instance.sync(cursor);
  await vi.waitFor(() => expect(state.base).toBeDefined());
  state.base!.poll.sync.talk = { revision: 99n, globalRev: 20n, individualRev: 30n };
  for (const operation of operations) state.base!.push.opStream.enqueue(operation as never);
  return pending;
}

afterEach(() => { vi.restoreAllMocks(); });

describe('engine call parsing', () => {
  it('turns an incoming 1:1 audio call into one notice with ids only', async () => {
    const state = await listening();
    const instance = await engineWithProfile();
    const createdTime = Date.now();
    const result = await receive(instance, state, [incomingOperation('call-1', { createdTime })]);
    expect(result.callNotices).toEqual([{ kind: 'incoming', callId: 'call-1', callerMid: CALLER, createdAt: createdTime }]);
    expect(result.operations).toEqual([]);
    expect(JSON.stringify(result.callNotices)).not.toMatch(/203\.0\.113|mpkey|tok-|zone-/);
    instance.revoke();
  });

  it('ignores a group call, a call from the own MID and an operation that cannot be parsed', async () => {
    const state = await listening();
    const instance = await engineWithProfile();
    const result = await receive(instance, state, [
      incomingOperation('call-group', { group: true, revision: 1 }),
      incomingOperation('call-self', { callerMid: OWN, revision: 2 }),
      { revision: 3, type: 'NOTIFIED_RECEIVED_CALL', param1: CALLER, param2: 'tok-x', param3: 'not json' },
    ]);
    // No call starts. Each operation gives one rejected notice with a fixed code and no route data.
    expect(result.callNotices?.every((notice) => notice.kind === 'rejected')).toBe(true);
    expect(result.callNotices?.map((notice) => (notice.kind === 'rejected' ? notice.code : ''))).toEqual([
      'call_group', 'call_caller_is_self', 'call_param_invalid']);
    instance.revoke();
  });

  it('turns CANCEL_CALL into a cancel notice when its callMid or from matches a stored call, and ignores other cancels', async () => {
    const state = await listening();
    const instance = await engineWithProfile();
    const result = await receive(instance, state, [
      incomingOperation('call-1', { revision: 1 }),
      incomingOperation('call-2', { callerMid: OTHER, revision: 2 }),
      cancelOperation('call-1', '', 3),
      cancelOperation('unrelated-mid', OTHER, 4),
      cancelOperation('nothing', 'nobody', 5),
    ]);
    expect(result.callNotices?.map((notice) => (notice.kind === 'rejected' ? `${notice.kind}:${notice.code}` : `${notice.kind}:${notice.callId}`))).toEqual([
      'incoming:call-1', 'incoming:call-2', 'cancelled:call-1', 'cancelled:call-2', 'rejected:call_cancel_unmatched']);
    instance.revoke();
  });

  it('keeps at most 8 calls: the oldest call cannot be answered, the newest can', async () => {
    const state = await listening();
    const { Client } = await import(new URL('../../../node_modules/@evex/linejs/client/client.js', import.meta.url).href) as { Client: { prototype: object } };
    const answerIncoming = vi.fn(async () => ({ send: vi.fn(), receive: vi.fn(), ended: new Promise(() => undefined), close: vi.fn() }));
    vi.spyOn(Client.prototype, 'call', 'get').mockReturnValue({ answerIncoming } as never);
    const instance = await engineWithProfile();
    await receive(instance, state, Array.from({ length: 9 }, (_unused, index) => incomingOperation(`call-${index}`, { revision: index + 1 })));
    const options = { deviceId: 'device', signal: new AbortController().signal, timeoutMs: 10_000 };
    await expect(instance.answerCall('call-0', options)).rejects.toMatchObject({ code: 'CALL_NOT_FOUND' });
    expect(answerIncoming).not.toHaveBeenCalled();
    await expect(instance.answerCall('call-8', options)).resolves.toBeDefined();
    expect(answerIncoming).toHaveBeenCalledTimes(1);
    instance.revoke();
  });

  it('refuses a call that is older than 60 s and answers one that is not', async () => {
    const state = await listening();
    const { Client } = await import(new URL('../../../node_modules/@evex/linejs/client/client.js', import.meta.url).href) as { Client: { prototype: object } };
    const answerIncoming = vi.fn(async () => ({ send: vi.fn(), receive: vi.fn(), ended: new Promise(() => undefined), close: vi.fn() }));
    vi.spyOn(Client.prototype, 'call', 'get').mockReturnValue({ answerIncoming } as never);
    const instance = await engineWithProfile();
    await receive(instance, state, [
      incomingOperation('call-old', { createdTime: Date.now() - 61_000, revision: 1 }),
      incomingOperation('call-new', { createdTime: Date.now() - 50_000, revision: 2 }),
    ]);
    const options = { deviceId: 'device', signal: new AbortController().signal, timeoutMs: 10_000 };
    await expect(instance.answerCall('call-old', options)).rejects.toMatchObject({ code: 'CALL_NOT_FOUND' });
    expect(answerIncoming).not.toHaveBeenCalled();
    await instance.answerCall('call-new', options);
    expect(answerIncoming).toHaveBeenCalledTimes(1);
    instance.revoke();
  });

  it('answers with the device id, the signal and the timeout, wraps the transport, and answers a call one time only', async () => {
    const state = await listening();
    const { Client } = await import(new URL('../../../node_modules/@evex/linejs/client/client.js', import.meta.url).href) as { Client: { prototype: object } };
    const transport = { send: vi.fn(async () => undefined), receive: vi.fn(() => (async function* () { yield Uint8Array.of(1); })()),
      ended: Promise.resolve({ by: 'remote' as const, extra: 'x' }), close: vi.fn(async () => undefined) };
    const answerIncoming = vi.fn(async () => transport);
    vi.spyOn(Client.prototype, 'call', 'get').mockReturnValue({ answerIncoming } as never);
    const instance = await engineWithProfile();
    await receive(instance, state, [incomingOperation('call-1')]);
    const signal = new AbortController().signal;
    const link = await instance.answerCall('call-1', { deviceId: 'device-1', signal, timeoutMs: 10_000 });
    expect(answerIncoming).toHaveBeenCalledWith(expect.objectContaining({ audio: expect.objectContaining({ callId: 'call-1', callerMid: CALLER }) }),
      { deviceId: 'device-1', signal, timeoutMs: 10_000 });
    await link.send(Uint8Array.of(5));
    expect(transport.send).toHaveBeenCalledWith(Uint8Array.of(5));
    const packets: Uint8Array[] = [];
    for await (const packet of link.receive()) packets.push(packet);
    expect(packets).toEqual([Uint8Array.of(1)]);
    await expect(link.ended).resolves.toEqual({ by: 'remote' });
    await link.close();
    expect(transport.close).toHaveBeenCalledTimes(1);
    await expect(instance.answerCall('call-1', { deviceId: 'device-1', signal, timeoutMs: 10_000 })).rejects.toMatchObject({ code: 'CALL_NOT_FOUND' });
    instance.revoke();
  });

  it('forgets a call on dropCall', async () => {
    const state = await listening();
    const instance = await engineWithProfile();
    await receive(instance, state, [incomingOperation('call-1')]);
    instance.dropCall('call-1');
    await expect(instance.answerCall('call-1', { deviceId: 'device-1', signal: new AbortController().signal, timeoutMs: 10_000 }))
      .rejects.toMatchObject({ code: 'CALL_NOT_FOUND' });
    instance.revoke();
  });
});
