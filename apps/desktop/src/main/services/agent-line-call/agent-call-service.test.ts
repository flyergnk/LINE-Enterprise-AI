// The Agent account call service: ring timer, answer gates, one answer at a time, cancel during an answer, port close, hang up.
// Test doubles for the gateway, the repository, the codec and the call port. The stream server listens on a free local port.
import { McpDomainError } from '@line-agent/database';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallState } from '../official-line-call/index.js';
import { AGENT_CALL_RING_LIMIT_MS, AgentCallService, type AgentCallServiceDeps } from './agent-call-service.js';
import type { CallAnswerOutcome, CallMainPort, CallWorkerEvent } from './gateway-types.js';
import type { CodecFactoryLike } from './opus-codec.js';

const ACCOUNT = 'agent-1';
const CALLER = 'u00000000000000000000000000000001';
const CALL_ID = 'call-1';
const CALLER_PRINCIPAL = { principalId: 'internal:voice' };

class FakePort implements CallMainPort {
  readonly posted: Uint8Array[] = [];
  readonly listeners = { message: [] as Array<(event: { data: unknown }) => void>, close: [] as Array<() => void> };
  started = false;
  closed = false;
  postMessage(packet: Uint8Array): void { this.posted.push(packet); }
  on(event: 'message' | 'close', listener: never): this {
    if (event === 'message') this.listeners.message.push(listener); else this.listeners.close.push(listener);
    return this;
  }
  start(): void { this.started = true; }
  close(): void { this.closed = true; }
  emitMessage(data: unknown): void { for (const listener of this.listeners.message) listener({ data }); }
  emitClose(): void { for (const listener of this.listeners.close) listener(); }
}

function fakeCodec(): CodecFactoryLike {
  return {
    newEncoder: () => ({ encode: () => Uint8Array.of(7), close: () => undefined }),
    newDecoder: () => ({ decode: () => ({ samples: new Int16Array(960), sampleRate: 48_000, channels: 1 }), close: () => undefined }),
  };
}

interface Harness {
  service: AgentCallService;
  port: FakePort;
  emit(event: CallWorkerEvent, accountId?: string): Promise<void>;
  gateway: { answerCall: ReturnType<typeof vi.fn>; hangUpCall: ReturnType<typeof vi.fn> };
  calls: Record<'hasDirectChat' | 'ensureCallDeviceId' | 'appendLog', ReturnType<typeof vi.fn>>;
  deps: { isAgentAccount: ReturnType<typeof vi.fn>; isAccountVerified: ReturnType<typeof vi.fn>; loadCodec: ReturnType<typeof vi.fn>; onFailure: ReturnType<typeof vi.fn>;
    mayAnswer: ReturnType<typeof vi.fn> };
  states: Array<[CallState, CallState]>;
  answer(): Promise<unknown>;
  hangUp(): Promise<unknown>;
  state(): Promise<unknown>;
}

const services: AgentCallService[] = [];

/** One tick of real I/O: lets the promise chains of the service end. */
const settle = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });

async function harness(overrides: { answer?: () => Promise<CallAnswerOutcome>; callAnswerOn?: boolean; known?: boolean; verified?: boolean } = {}): Promise<Harness> {
  const port = new FakePort();
  let listener: ((accountId: string, event: CallWorkerEvent) => void) | null = null;
  const gateway = {
    onCallEvent: vi.fn((next: (accountId: string, event: CallWorkerEvent) => void) => { listener = next; return () => { listener = null; }; }),
    answerCall: vi.fn(overrides.answer ?? (async (): Promise<CallAnswerOutcome> => ({ ok: true, port }))),
    hangUpCall: vi.fn(),
  };
  const calls = {
    hasDirectChat: vi.fn(async () => overrides.known ?? true),
    ensureCallDeviceId: vi.fn(async (_accountId: string, candidate: string) => candidate),
    appendLog: vi.fn(async () => undefined),
  };
  const deps = {
    isAgentAccount: vi.fn(async () => true),
    isAccountVerified: vi.fn(async () => overrides.verified ?? true),
    mayAnswer: vi.fn(async () => overrides.callAnswerOn ?? true),
    loadCodec: vi.fn(async () => fakeCodec()),
    onFailure: vi.fn(),
  };
  const service = new AgentCallService({ gateway, calls, ...deps, now: () => Date.now() } as unknown as AgentCallServiceDeps);
  services.push(service);
  const states: Array<[CallState, CallState]> = [];
  service.onChange((next, prev) => states.push([next, prev]));
  await service.start();
  const call = (name: 'line_call_get_state' | 'line_call_answer' | 'line_call_hang_up', args: Record<string, unknown> = {}): Promise<unknown> =>
    service.tools.call(name, args, new AbortController().signal, CALLER_PRINCIPAL);
  return {
    service, port, gateway, calls, deps, states,
    emit: async (event, accountId = ACCOUNT) => { listener?.(accountId, event); await settle(); },
    answer: () => call('line_call_answer', { callId: CALL_ID }),
    hangUp: () => call('line_call_hang_up', { callId: CALL_ID }),
    state: () => call('line_call_get_state'),
  };
}

const incoming = (createdAt = Date.now()): CallWorkerEvent => ({ type: 'callIncoming', accountId: ACCOUNT, callId: CALL_ID, callerMid: CALLER, createdAt } as unknown as CallWorkerEvent);
const event = (type: 'callCancelled' | 'callEnded'): CallWorkerEvent => (type === 'callEnded'
  ? { type, accountId: ACCOUNT, callId: CALL_ID, by: 'remote' } : { type, accountId: ACCOUNT, callId: CALL_ID }) as unknown as CallWorkerEvent;

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); });
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.stop()));
  vi.useRealTimers();
});

describe('AgentCallService ring', () => {
  it('shows a ringing call and gives it up after 60 s from its creation', async () => {
    const h = await harness();
    await h.emit(incoming());
    expect(h.service.current()).toMatchObject({ phase: 'ringing', callId: CALL_ID, chatId: CALLER, chatType: 'direct', media: 'voice' });
    expect(await h.state()).toMatchObject({ phase: 'ringing', callId: CALL_ID });
    vi.advanceTimersByTime(AGENT_CALL_RING_LIMIT_MS - 1);
    expect(h.service.current().phase).toBe('ringing');
    vi.advanceTimersByTime(1);
    expect(h.service.current().phase).toBe('none');
    expect(h.states.map(([next]) => next.phase)).toEqual(['ringing', 'none']);
  });

  it('counts the 60 s from the creation time of the call', async () => {
    const h = await harness();
    await h.emit(incoming(Date.now() - 40_000));
    vi.advanceTimersByTime(19_999);
    expect(h.service.current().phase).toBe('ringing');
    vi.advanceTimersByTime(1);
    expect(h.service.current().phase).toBe('none');
  });

  it('ignores a call that is 60 s old, a call of an account that is not an Agent account, and a second call', async () => {
    const h = await harness();
    await h.emit(incoming(Date.now() - AGENT_CALL_RING_LIMIT_MS));
    expect(h.service.current().phase).toBe('none');
    h.deps.isAgentAccount.mockResolvedValueOnce(false);
    await h.emit(incoming());
    expect(h.service.current().phase).toBe('none');
    await h.emit(incoming());
    await h.emit({ ...incoming(), callId: 'call-2' } as CallWorkerEvent);
    expect(h.service.current().callId).toBe(CALL_ID);
  });

  it('drops a ringing call that the caller cancels', async () => {
    const h = await harness();
    await h.emit(incoming());
    await h.emit(event('callCancelled'));
    expect(h.service.current().phase).toBe('none');
  });
});

describe('AgentCallService answer gates', () => {
  it('refuses an answer when the account is not verified, the chat is unknown or the call answer is off, and never calls the worker', async () => {
    const cases: Array<[Parameters<typeof harness>[0], string]> = [
      [{ verified: false }, 'permission_account_unverified'],
      [{ known: false }, 'permission_call_chat_unknown'],
      [{ callAnswerOn: false }, 'permission_call_answer_off'],
    ];
    for (const [overrides, code] of cases) {
      const h = await harness(overrides);
      await h.emit(incoming());
      const error = await h.answer().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(McpDomainError);
      expect(error).toMatchObject({ code: 'PERMISSION_DENIED', message: code });
      expect(h.gateway.answerCall).not.toHaveBeenCalled();
      expect(h.service.current().phase).toBe('ringing');
    }
  });

  it('asks the Agent permission whitelist (call.answer) for the caller of the call', async () => {
    const h = await harness();
    await h.emit(incoming());
    await h.answer();
    expect(h.deps.mayAnswer).toHaveBeenCalledWith(ACCOUNT, CALLER);
  });

  it('answers: the codec loads first, the device id comes from the repository and the call becomes active', async () => {
    const h = await harness();
    await h.emit(incoming());
    expect(await h.answer()).toEqual({ ok: true });
    expect(h.deps.loadCodec).toHaveBeenCalledTimes(1);
    expect(h.calls.ensureCallDeviceId).toHaveBeenCalledWith(ACCOUNT, expect.stringMatching(/^[A-Za-z0-9+/]{43}=$/));
    const [accountId, request] = h.gateway.answerCall.mock.calls[0] as [string, { callId: string; deviceId: string }];
    expect(accountId).toBe(ACCOUNT);
    expect(request).toEqual({ callId: CALL_ID, deviceId: expect.stringMatching(/^[A-Za-z0-9+/]{43}=$/) });
    expect(h.port.started).toBe(true);
    expect(h.service.current().phase).toBe('active');
    await settle();
    expect(h.calls.appendLog).toHaveBeenCalledWith(expect.objectContaining({ accountId: ACCOUNT, callId: CALL_ID, action: 'answer', result: 'ok', channel: 'linejs' }));
  });

  it('does not answer when the codec cannot load', async () => {
    const h = await harness();
    h.deps.loadCodec.mockRejectedValueOnce(new Error('missing'));
    await h.emit(incoming());
    expect(await h.answer()).toEqual({ error: { code: 'call_answer_failed:codec_unavailable' } });
    expect(h.gateway.answerCall).not.toHaveBeenCalled();
    expect(h.service.current().phase).toBe('ringing');
  });

  it('keeps the call after a failure that never reached the worker, and ends it after another failure', async () => {
    const busy = await harness({ answer: async () => ({ ok: false, code: 'call_answer_failed:busy' }) });
    await busy.emit(incoming());
    expect(await busy.answer()).toEqual({ error: { code: 'call_answer_failed:busy' } });
    expect(busy.service.current().phase).toBe('ringing');
    const failed = await harness({ answer: async () => ({ ok: false, code: 'call_answer_failed:timeout' }) });
    await failed.emit(incoming());
    expect(await failed.answer()).toEqual({ error: { code: 'call_answer_failed:timeout' } });
    expect(failed.service.current().phase).toBe('none');
    expect(failed.deps.onFailure).toHaveBeenCalledWith('official_line_call:agent:call_answer_failed:timeout', undefined);
  });
});

describe('AgentCallService one answer at a time', () => {
  it('answers a second answer with call_answer_failed:busy and does not touch the first answer', async () => {
    let release: (outcome: CallAnswerOutcome) => void = () => undefined;
    const h = await harness({ answer: () => new Promise<CallAnswerOutcome>((resolve) => { release = resolve; }) });
    await h.emit(incoming());
    const first = h.answer();
    await settle();
    expect(await h.answer()).toEqual({ error: { code: 'call_answer_failed:busy' } });
    expect(h.gateway.answerCall).toHaveBeenCalledTimes(1);
    expect(h.service.current().phase).toBe('ringing');
    release({ ok: true, port: h.port });
    expect(await first).toEqual({ ok: true });
    expect(h.service.current().phase).toBe('active');
    expect(h.port.closed).toBe(false);
  });

  it('frees the port and answers call_not_found when the caller cancels while the answer runs', async () => {
    let release: (outcome: CallAnswerOutcome) => void = () => undefined;
    const h = await harness({ answer: () => new Promise<CallAnswerOutcome>((resolve) => { release = resolve; }) });
    await h.emit(incoming());
    const pending = h.answer();
    await settle();
    await h.emit(event('callCancelled'));
    expect(h.service.current().phase).toBe('none');
    release({ ok: true, port: h.port });
    expect(await pending).toEqual({ error: { code: 'call_not_found' } });
    expect(h.port.closed).toBe(true);
    expect(h.port.started).toBe(false);
  });
});

describe('AgentCallService active call', () => {
  it('ends the call when the call port closes', async () => {
    const h = await harness();
    await h.emit(incoming());
    await h.answer();
    h.port.emitClose();
    expect(h.service.current().phase).toBe('none');
    expect(h.port.closed).toBe(true);
    expect(h.states.map(([next]) => next.phase)).toEqual(['ringing', 'active', 'none']);
  });

  it('ends the call on callEnded and keeps it on callCancelled', async () => {
    const h = await harness();
    await h.emit(incoming());
    await h.answer();
    await h.emit(event('callCancelled'));
    expect(h.service.current().phase).toBe('active');
    await h.emit(event('callEnded'));
    expect(h.service.current().phase).toBe('none');
  });

  it('ignores an event of another account or another call', async () => {
    const h = await harness();
    await h.emit(incoming());
    await h.emit(event('callCancelled'), 'agent-2');
    await h.emit({ ...event('callCancelled'), callId: 'call-2' } as CallWorkerEvent);
    expect(h.service.current().phase).toBe('ringing');
  });

  it('hangs up through the worker, frees the port and goes to none', async () => {
    const h = await harness();
    await h.emit(incoming());
    await h.answer();
    expect(await h.hangUp()).toEqual({ ok: true });
    expect(h.gateway.hangUpCall).toHaveBeenCalledWith(ACCOUNT, CALL_ID);
    expect(h.port.closed).toBe(true);
    expect(h.service.current().phase).toBe('none');
  });

  it('refuses a hang up while the call rings', async () => {
    const h = await harness();
    await h.emit(incoming());
    expect(await h.hangUp()).toEqual({ error: { code: 'call_not_active' } });
    expect(h.gateway.hangUpCall).not.toHaveBeenCalled();
  });

  it('hangs up an active call when the service stops', async () => {
    const h = await harness();
    await h.emit(incoming());
    await h.answer();
    await h.service.stop();
    expect(h.gateway.hangUpCall).toHaveBeenCalledWith(ACCOUNT, CALL_ID);
    expect(h.service.current().phase).toBe('none');
  });

  it('sends the client audio of the voice route to the call port as Opus packets, and decodes the call audio', async () => {
    const h = await harness();
    await h.emit(incoming());
    await h.answer();
    const session = h.service.openPlayback(48_000, {});
    session.write(Buffer.alloc(1920));
    await vi.advanceTimersByTimeAsync(0);
    expect(h.port.posted.map((packet) => [...packet])).toEqual([[0, 7]]);
    const pushed = vi.spyOn(h.service.stream, 'pushAudio');
    h.port.emitMessage(Uint8Array.of(1, 2, 3));
    h.port.emitMessage(new Uint8Array(0));
    h.port.emitMessage(new Uint8Array(1501));
    expect(pushed).toHaveBeenCalledTimes(1);
    session.close();
  });

  it('refuses the voice playback when no call is active', async () => {
    const h = await harness();
    const onError = vi.fn();
    h.service.openPlayback(48_000, { onError });
    await Promise.resolve();
    expect(onError).toHaveBeenCalledWith('call_not_active');
  });
});
