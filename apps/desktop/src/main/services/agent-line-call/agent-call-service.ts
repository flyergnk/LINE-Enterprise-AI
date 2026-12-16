// The Agent account call service (docs/architecture/agent-line-call.md section 1).
// It holds the call state of one 1:1 audio call of an Agent account, answers it through the worker (linejs `answerIncoming`), joins the
// call stream (audio from the call to the client, audio from the client to the call) and writes the call log (channel `linejs`).
// One call at a time. The route, the commParam, the mpkey and the credentials stay in the worker; Main sees the call id, the caller MID and
// the Opus packets of the private call port only. No audio, no key and no token is logged or kept after the call.
import { randomBytes } from 'node:crypto';
import {
  LINE_CALL_ANSWER_TOOL_NAME, LINE_CALL_GET_STATE_TOOL_NAME, LINE_CALL_HANG_UP_TOOL_NAME, LINE_CALL_OPEN_STREAM_TOOL_NAME,
  OFFICIAL_LINE_ANSWER_CALL_TOOL_NAME, OFFICIAL_LINE_GET_CALL_STATE_TOOL_NAME, OFFICIAL_LINE_HANG_UP_TOOL_NAME, OFFICIAL_LINE_OPEN_CALL_STREAM_TOOL_NAME,
  type LineCallToolName,
} from '@line-agent/contracts';
import type { OfficialLineCallRepository } from '@line-agent/database';
import {
  CallStreamServer, createCallTools, NO_CALL, type CallState, type CallStateView, type OfficialLineCallTools,
} from '../official-line-call/index.js';
import type { PlaybackHandlers, PlaybackSession } from '../official-line-call/index.js';
import { MEDIA_STATS_INTERVAL_MS, MEDIA_STATS_PERIODIC_LIMIT, PeakMeter, statCount } from '../official-line-call/media-stats.js';
import type { AgentCallGateway, CallMainPort, CallWorkerEvent } from './gateway-types.js';
import { OpusBridge, OPUS_SAMPLE_RATE, splitPlanetPrefix, withPlanetPrefix, type LoadCodecFactory } from './opus-codec.js';
import { Uplink } from './uplink.js';

/** An incoming call that nobody answers is dropped after this time (ms) from its creation. The worker refuses an older call too. */
export const AGENT_CALL_RING_LIMIT_MS = 60_000;

/**
 * One stage of an incoming call. `stage` is `worker_observed`, `worker_dropped`, `main_received`, `main_dropped`, `ringing`, `ring_timeout`,
 * `decision` or `answer`. `code` and `info` are fixed machine codes (letters, digits and `_ . : -`).
 */
export interface AgentCallTrace { accountId: string; callId: string | null; stage: string; code: string; info?: string }

/** At most this many trace records in one window. One `trace_limited` record names the rest. */
export const AGENT_CALL_TRACE_LIMIT = 40;
export const AGENT_CALL_TRACE_WINDOW_MS = 60_000;
/** At most this many media rows (`media_*`) for one call. */
export const AGENT_CALL_MEDIA_ROW_LIMIT = 30;
/** The code limit is the limit of `call_answer_failed:<cause>` (67 characters), so a real answer code is never replaced. The longest audit detail is about 149 characters (limit 160): `agent_call:voice:` + code + `:` + info of 64 characters. */
const TRACE_CODE_PATTERN = /^[A-Za-z0-9_.:-]{1,67}$/;
const TRACE_INFO_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;

type Calls = Pick<OfficialLineCallRepository, 'hasDirectChat' | 'ensureCallDeviceId' | 'appendLog'>;

export interface AgentCallServiceDeps {
  gateway: AgentCallGateway;
  calls: Calls;
  /** The answer rule of the Agent permission whitelist: the Primary Admin, or a whitelisted caller with `call.answer` ALLOW (mayAnswerAgentCall). */
  mayAnswer(accountId: string, callerMid: string): Promise<boolean>;
  /** True for an account with the product role AGENT. */
  isAgentAccount(accountId: string): Promise<boolean>;
  /** The same send check that the Agent account uses for a message (the account is logged in and verified). */
  isAccountVerified(accountId: string): Promise<boolean>;
  loadCodec: LoadCodecFactory;
  /** A bounded machine slug of a failure (codes only). */
  onFailure(slug: string, error?: unknown): void;
  /** One bounded record of a call stage for the audit (fixed codes and ids only). The service limits the rate. */
  onTrace?(entry: AgentCallTrace): void;
  /** False when the wiring has no voice service (no answerer). The record `voice:voice_service_missing` then names it. */
  voiceAttached?: boolean;
  /** The port of the call stream server. 0 gives a free port (the stream url has the real port). */
  streamPort?: number;
  now?(): number;
}

interface Session {
  accountId: string;
  callId: string;
  callerMid: string;
  phase: 'ringing' | 'active';
  /** True from the start of an answer until its end: a second answer is refused and does not touch the session. */
  answering: boolean;
  ringTimer: NodeJS.Timeout | null;
  port: CallMainPort | null;
  bridge: OpusBridge | null;
  uplink: Uplink | null;
  /** The playback session of the client uplink (audio from the stream client). */
  clientUplink: PlaybackSession | null;
  /** The refusal of the client audio (a second writer) is reported once for each client connection. */
  busyReported: boolean;
  /** Counts and peak levels of the media of this call (no audio). Null before the answer. */
  stats: MediaStats | null;
  statsTimer: NodeJS.Timeout | null;
  statsTicks: number;
}

/** Counters of the Main end of the media path of one call. The peaks are the levels since the last stage record. */
interface MediaStats {
  /** Opus packets that came from the call port. */
  dlPackets: number;
  /** Packets that gave one PCM frame, and packets that the decoder refused. */
  dlDecoded: number;
  dlFailed: number;
  dlPeak: PeakMeter;
  /** Samples (48 kHz mono) of the last decoded packet: 960 is 20 ms, 1920 is 40 ms. */
  dlLastSamples: number;
  /** Received payloads by the prefix byte that was removed: 0x00, 0x10, and any other value. */
  dlPrefix00: number;
  dlPrefix10: number;
  dlPrefixOther: number;
  /** `media_pfx` rows written (the first payloads whose prefix is not 0x00 or 0x10). */
  dlPfxTraced: number;
  /** 20 ms frames put in the uplink queue, frames encoded, packets given to the call port, refused posts. */
  ulQueued: number;
  ulEncoded: number;
  ulSent: number;
  ulErrors: number;
  /** Level of the PCM before the encoder. */
  ulPeak: PeakMeter;
}

function newStats(): MediaStats {
  return { dlPackets: 0, dlDecoded: 0, dlFailed: 0, dlPeak: new PeakMeter(), dlLastSamples: 0, dlPrefix00: 0, dlPrefix10: 0, dlPrefixOther: 0, dlPfxTraced: 0, ulQueued: 0, ulEncoded: 0, ulSent: 0, ulErrors: 0, ulPeak: new PeakMeter() };
}

/** Codes of the gateway for an answer that never reached the worker. */
const NOT_REACHED_WORKER_CODES: readonly string[] = ['call_answer_failed:busy', 'call_answer_failed:unavailable',
  'call_answer_failed:channel_failed', 'call_answer_failed:post_failed'];

const LINE_TO_OFFICIAL = {
  [LINE_CALL_GET_STATE_TOOL_NAME]: OFFICIAL_LINE_GET_CALL_STATE_TOOL_NAME,
  [LINE_CALL_ANSWER_TOOL_NAME]: OFFICIAL_LINE_ANSWER_CALL_TOOL_NAME,
  [LINE_CALL_HANG_UP_TOOL_NAME]: OFFICIAL_LINE_HANG_UP_TOOL_NAME,
  [LINE_CALL_OPEN_STREAM_TOOL_NAME]: OFFICIAL_LINE_OPEN_CALL_STREAM_TOOL_NAME,
} as const;

export interface LineCallTools {
  call(name: LineCallToolName, args: Record<string, unknown>, signal: AbortSignal, caller: { principalId: string }): Promise<unknown>;
}

function stateOf(session: Session | null): CallState {
  if (!session) return NO_CALL;
  return { phase: session.phase, callId: session.callId, chatId: session.callerMid, title: null, chatType: 'direct', media: 'voice', camera: null };
}

export class AgentCallService {
  /** The call tools with the names of the official call tools: the built-in voice service calls them. */
  readonly officialTools: OfficialLineCallTools;
  /** The MCP tools `line_call_*`. */
  readonly tools: LineCallTools;
  readonly stream: CallStreamServer;
  private session: Session | null = null;
  private readonly listeners = new Set<(next: CallState, prev: CallState) => void>();
  private unsubscribe: (() => void) | null = null;
  private stopped = false;
  private lastClosed: Session | null = null;
  /** The call log writes that have not ended. `stop` waits for them. */
  private readonly pendingWrites = new Set<Promise<void>>();
  /** Media rows written for each call (the latest calls only). */
  private readonly mediaRows = new Map<string, number>();
  private readonly traceBudgets = { worker: { windowStart: 0, count: 0, skipped: 0 }, main: { windowStart: 0, count: 0, skipped: 0 },
    media: { windowStart: 0, count: 0, skipped: 0 } };

  constructor(private readonly deps: AgentCallServiceDeps) {
    this.stream = new CallStreamServer({
      port: deps.streamPort ?? 0,
      isActive: (callId) => this.session?.callId === callId && this.session.phase === 'active',
      onLog: (entry) => {
        const known = this.session?.callId === entry.callId ? this.session : this.lastClosed?.callId === entry.callId ? this.lastClosed : null;
        this.writeLog(known?.accountId ?? null, entry.callId, known?.callerMid ?? null, entry.action, entry.result, null);
      },
      // The stream client left: its writer closes, so another writer (the voice service) can open.
      onSession: (callId, hello) => {
        const session = this.session;
        // A new client (hello) replaces the old one: its writer opens at the first audio with the rate of this client.
        if (!session || session.callId !== callId) return;
        session.clientUplink?.close();
        session.clientUplink = null;
        session.busyReported = false;
      },
      onUplink: (callId, pcm, sampleRate) => {
        const session = this.session;
        if (!session || session.callId !== callId || session.phase !== 'active' || !session.uplink) return;
        // One playback session for the client of this call. The rate of the hello is the rate of the audio.
        // One writer at a time: while the voice service writes, the audio of the client is refused (one report for each call).
        if (!session.clientUplink) {
          if (session.uplink.busy) {
            if (!session.busyReported) { session.busyReported = true; deps.onFailure('official_line_call:agent:media_uplink_busy'); }
            return;
          }
          session.clientUplink = session.uplink.open(sampleRate, { onError: (code) => deps.onFailure(`official_line_call:agent:${code}`) });
        }
        session.clientUplink.write(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength));
      },
    });
    this.officialTools = createCallTools({
      current: () => ({ state: this.view(), error: null }),
      authorize: (action, state) => this.authorize(action, state),
      act: (action, _options, signal) => this.act(action, signal),
      openStream: (callId) => ({ url: this.stream.url(), token: this.stream.agentTokens.issue(callId) }),
      log: (entry) => this.writeLog(this.session?.accountId ?? this.lastClosed?.accountId ?? null, entry.state.callId, entry.state.chatId, entry.action, entry.result, entry.principalId),
    });
    this.tools = {
      call: (name, args, signal, caller) => this.officialTools.call(LINE_TO_OFFICIAL[name], args, signal, caller),
    };
  }

  async start(): Promise<void> {
    // The events start only after the stream server listens; a failed start leaves no subscription.
    await this.stream.start();
    this.unsubscribe = this.deps.gateway.onCallEvent((accountId, event) => { void this.onEvent(accountId, event); });
  }

  /** Ends the call, stops the stream server and the event subscription. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    const session = this.session;
    if (session?.phase === 'active') this.deps.gateway.hangUpCall(session.accountId, session.callId);
    this.closeSession(session);
    await this.stream.shutdown().catch(() => undefined);
    // The log writes that the stop started (stream_close rows) end before the caller closes the database.
    while (this.pendingWrites.size > 0) await Promise.allSettled([...this.pendingWrites]);
  }

  /** The voice service gives one stage record of the current call here (stage `voice`). A record of another call is ignored. */
  traceVoice(callId: string, code: string, info?: string): void {
    const session = this.session ?? this.lastClosed;
    if (session && session.callId === callId) this.trace(session.accountId, callId, 'voice', code, info);
  }

  /**
   * One stage record of the warm call Agent (stage `voice`, no call id): the warm process lives outside a call. The same budget and the same code
   * and info rules as the records of a call. `accountId` is the Agent account.
   */
  traceWarm(accountId: string, code: string, info?: string): void {
    this.trace(accountId, null, 'voice', code, info);
  }

  /** The current call state (the voice service reads it). */
  current(): CallState { return stateOf(this.session); }

  /** The account of the current call, or null. */
  currentAccountId(): string | null { return this.session?.accountId ?? null; }

  /** The listener gets each change of the call state (the voice service uses it). */
  onChange(listener: (next: CallState, prev: CallState) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** The playback of the voice routes: audio goes to the call of the session. A route that starts with no active call gets an inert session. */
  openPlayback = (sampleRate: number, handlers: PlaybackHandlers): PlaybackSession => {
    const uplink = this.session?.uplink;
    if (!uplink) {
      queueMicrotask(() => handlers.onError?.('call_not_active'));
      return { write: () => undefined, flush: () => undefined, end: () => undefined, close: () => undefined };
    }
    return uplink.open(sampleRate, handlers);
  };

  private view(): CallStateView {
    const s = stateOf(this.session);
    return { phase: s.phase, callId: s.callId, chatId: s.chatId, title: s.title, chatType: s.chatType, media: s.media, camera: s.camera };
  }

  private emit(prev: CallState): void {
    const next = this.current();
    for (const listener of [...this.listeners]) {
      try { listener(next, prev); } catch (error) { this.deps.onFailure('official_line_call:agent:listener_failed', error); }
    }
  }

  private writeLog(accountId: string | null, callId: string | null, chatId: string | null, action: string, result: string, principalId: string | null): void {
    const write = this.deps.calls.appendLog({ accountId, callId, chatType: chatId ? 'direct' : null, chatId, action: action as never, result,
      principalId, channel: 'linejs' }).catch((error: unknown) => { this.deps.onFailure('official_line_call:agent:call_log_write_failed', error); });
    this.pendingWrites.add(write);
    void write.finally(() => { this.pendingWrites.delete(write); });
  }

  /** Passes one stage record to the audit sink. A flood writes at most `AGENT_CALL_TRACE_LIMIT` records in each window. It never throws. */
  private trace(accountId: string, callId: string | null, stage: string, code: string, info?: string): void {
    if (!this.deps.onTrace) return;
    try {
      // At most `AGENT_CALL_MEDIA_ROW_LIMIT` media rows (`media_*`) for one call, from every source (worker, Main, voice service).
      if (code.startsWith('media_') && callId !== null) {
        const rows = (this.mediaRows.get(callId) ?? 0) + 1;
        if (rows > AGENT_CALL_MEDIA_ROW_LIMIT) return;
        this.mediaRows.set(callId, rows);
        if (this.mediaRows.size > 8) this.mediaRows.delete(this.mediaRows.keys().next().value!);
      }
      const now = (this.deps.now ?? Date.now)();
      // Two budgets: a burst of rejected worker operations cannot hide the rows of a call that reached Main.
      // The media stage records (`media_*`) have their own budget: they cannot hide the rows of the call stages.
      const kind = code.startsWith('media_') ? 'media' : stage.startsWith('worker_') ? 'worker' : 'main';
      const budget = this.traceBudgets[kind];
      if (now - budget.windowStart >= AGENT_CALL_TRACE_WINDOW_MS) {
        const skipped = budget.skipped;
        budget.windowStart = now; budget.count = 0; budget.skipped = 0;
        if (skipped > 0) this.deps.onTrace({ accountId, callId: null, stage: 'trace_limited', code: 'skipped', info: `${kind}:${Math.min(skipped, 99999)}` });
      }
      if (budget.count >= AGENT_CALL_TRACE_LIMIT) { budget.skipped += 1; return; }
      budget.count += 1;
      const safeCode = TRACE_CODE_PATTERN.test(code) ? code : 'invalid_code';
      this.deps.onTrace({ accountId, callId, stage, code: safeCode, ...(info !== undefined && TRACE_INFO_PATTERN.test(info) ? { info } : {}) });
    } catch { /* the audit is an observer: it never changes the call */ }
  }

  private async onEvent(accountId: string, event: CallWorkerEvent): Promise<void> {
    if (this.stopped) return;
    const prev = this.current();
    if (event.type === 'callTrace') {
      this.trace(accountId, event.callId ?? null, `worker_${event.stage}`, event.code, event.info);
      return;
    }
    if (event.type === 'callGatewayDrop') {
      this.trace(accountId, event.callId, 'main_dropped', event.code);
      return;
    }
    if (event.type === 'callIncoming') {
      this.trace(accountId, event.callId, 'main_received', 'call_incoming');
      // One call at a time: a second incoming call while one exists is left to ring out in LINE.
      if (this.session) { this.trace(accountId, event.callId, 'main_dropped', 'session_exists'); return; }
      if (!(await this.deps.isAgentAccount(accountId).catch(() => false))) { this.trace(accountId, event.callId, 'main_dropped', 'not_agent_account'); return; }
      if (this.stopped || this.session) { this.trace(accountId, event.callId, 'main_dropped', this.stopped ? 'service_stopped' : 'session_exists'); return; }
      const now = (this.deps.now ?? Date.now)();
      const remaining = AGENT_CALL_RING_LIMIT_MS - (now - event.createdAt);
      if (remaining <= 0) { this.trace(accountId, event.callId, 'main_dropped', 'ring_limit_passed', `age_s:${Math.round((now - event.createdAt) / 1000)}`); return; }
      const session: Session = { accountId, callId: event.callId, callerMid: event.callerMid, phase: 'ringing', answering: false, ringTimer: null,
        port: null, bridge: null, uplink: null, clientUplink: null, busyReported: false, stats: null, statsTimer: null, statsTicks: 0 };
      session.ringTimer = setTimeout(() => {
        if (this.session !== session || session.phase !== 'ringing') return;
        this.trace(accountId, session.callId, 'ring_timeout', 'not_answered');
        const before = this.current();
        this.closeSession(session);
        this.emit(before);
      }, remaining);
      session.ringTimer.unref();
      this.session = session;
      this.trace(accountId, event.callId, 'ringing', 'session_open');
      // No voice service: nothing answers this call. The record names the reason.
      if (this.deps.voiceAttached === false) this.trace(accountId, event.callId, 'voice', 'voice_service_missing');
      this.emit(prev);
      return;
    }
    const session = this.session;
    this.trace(accountId, event.callId, 'main_received', event.type === 'callCancelled' ? 'call_cancelled' : 'call_ended',
      session && session.accountId === accountId && session.callId === event.callId ? 'matched' : 'unmatched');
    if (!session || session.accountId !== accountId || session.callId !== event.callId) return;
    // A cancel of a call that is active is no end: the end comes as `callEnded`.
    if (event.type === 'callCancelled' && session.phase !== 'ringing') return;
    this.closeSession(session);
    this.emit(prev);
  }

  /** Two media stage records of the Main end: `media_dl` (call to client) and `media_ul` (client to call). Counts and peak levels only. */
  private traceMedia(session: Session, withPrefix: boolean): void {
    const stats = session.stats;
    if (!stats) return;
    // `media_px`: the prefix bytes that were removed from received payloads (`px:<0x00>:<0x10>:<other>`). One record at the first tick and one at the end.
    if (withPrefix) {
      this.trace(session.accountId, session.callId, 'voice', 'media_px',
        `px:${statCount(stats.dlPrefix00)}:${statCount(stats.dlPrefix10)}:${statCount(stats.dlPrefixOther)}`);
    }
    this.trace(session.accountId, session.callId, 'voice', 'media_dl',
      `rx:${statCount(stats.dlPackets)}:dec:${statCount(stats.dlDecoded)}:f:${statCount(stats.dlFailed, 999)}:pk:${stats.dlPeak.take()}:s:${statCount(stats.dlLastSamples, 9999)}`);
    this.trace(session.accountId, session.callId, 'voice', 'media_ul',
      `q:${statCount(stats.ulQueued)}:enc:${statCount(stats.ulEncoded)}:tx:${statCount(stats.ulSent)}:e:${statCount(stats.ulErrors, 999)}:pk:${stats.ulPeak.take()}`);
  }

  /** Frees one session: timers, codec, uplink, port and stream. */
  private closeSession(session: Session | null): void {
    if (!session) return;
    if (session.ringTimer) clearTimeout(session.ringTimer);
    session.ringTimer = null;
    if (session.statsTimer) clearInterval(session.statsTimer);
    session.statsTimer = null;
    // The last media records of the call (before the uplink queue and the codec are freed).
    if (session.stats) this.traceMedia(session, true);
    session.stats = null;
    session.uplink?.close();
    session.clientUplink?.close();
    session.bridge?.close();
    try { session.port?.close(); } catch { /* the port is already closed */ }
    session.port = null; session.bridge = null; session.uplink = null; session.clientUplink = null;
    if (this.session === session) { this.session = null; this.lastClosed = session; }
    this.stream.endCall(session.callId);
  }

  private async authorize(action: 'answer' | 'open_stream' | 'set_camera' | 'decline' | 'hang_up', state: CallStateView): Promise<string | null> {
    const session = this.session;
    if (!session || state.callId !== session.callId) return 'call_not_found';
    const verified = await this.deps.isAccountVerified(session.accountId).catch(() => false);
    const known = await this.deps.calls.hasDirectChat(session.accountId, session.callerMid).catch(() => false);
    // Decline and hang up are always allowed. Answer, stream and camera follow the one Agent permission whitelist: the Primary Admin, or a
    // whitelisted caller whose `call.answer` permission is ALLOW (mayAnswerAgentCall). The caller has a stored direct chat.
    let code: string | null = null;
    if (action === 'answer' || action === 'open_stream' || action === 'set_camera') {
      if (!verified) code = 'permission_account_unverified';
      else if (!known) code = 'permission_call_chat_unknown';
      else if (!(await this.deps.mayAnswer(session.accountId, session.callerMid).catch(() => false))) code = 'permission_call_answer_off';
    }
    if (action === 'answer' || action === 'decline') {
      this.trace(session.accountId, session.callId, 'decision', code ?? 'allowed', `${action}:${verified ? 'verified' : 'unverified'}:${known ? 'known_chat' : 'unknown_chat'}`);
    }
    return code;
  }

  private async act(action: 'answer' | 'decline' | 'hang_up' | 'set_camera', signal: AbortSignal): Promise<{ ok: true } | { ok: false; code: string }> {
    const session = this.session;
    if (!session) return { ok: false, code: 'call_not_found' };
    if (action === 'hang_up') {
      const prev = this.current();
      this.deps.gateway.hangUpCall(session.accountId, session.callId);
      this.closeSession(session);
      this.emit(prev);
      return { ok: true };
    }
    if (action !== 'answer') return { ok: false, code: 'call_action_unsupported' };
    // One answer at a time: the second answer does not touch the session (the first answer owns it).
    if (session.answering) return { ok: false, code: 'call_answer_failed:busy' };
    session.answering = true;
    try {
      const result = await this.answer(session, signal);
      this.trace(session.accountId, session.callId, 'answer', result.ok ? 'ok' : result.code);
      return result;
    } finally { session.answering = false; }
  }

  private async answer(session: Session, signal: AbortSignal): Promise<{ ok: true } | { ok: false; code: string }> {
    const fail = (code: string, error?: unknown): { ok: false; code: string } => {
      this.deps.onFailure(`official_line_call:agent:${code}`, error);
      return { ok: false, code };
    };
    // The codec loads before the answer, so a missing codec never leaves an answered call without audio.
    let bridge: OpusBridge;
    try { bridge = await OpusBridge.create(this.deps.loadCodec); }
    catch (error) { return fail('call_answer_failed:codec_unavailable', error); }
    if (this.session !== session || signal.aborted) { bridge.close(); return { ok: false, code: 'call_not_found' }; }
    let deviceId: string | null;
    try {
      deviceId = await this.deps.calls.ensureCallDeviceId(session.accountId, randomBytes(32).toString('base64'));
    } catch (error) { bridge.close(); return fail('call_answer_failed:device_id_unavailable', error); }
    if (!deviceId) { bridge.close(); return fail('call_answer_failed:device_id_unavailable'); }
    const outcome = await this.deps.gateway.answerCall(session.accountId, { callId: session.callId, deviceId }, signal);
    if (!outcome.ok) {
      bridge.close();
      // A refusal that never reached the worker leaves the call as it was. After any other failure the worker keeps no call: the session ends here.
      if (!NOT_REACHED_WORKER_CODES.includes(outcome.code)) {
        const prev = this.current();
        if (this.session === session) { this.closeSession(session); this.emit(prev); }
      }
      return fail(outcome.code);
    }
    if (this.session !== session) {
      // The call ended while the answer ran (cancel or stop): free the port and the codec.
      bridge.close();
      try { outcome.port.close(); } catch { /* the port is already closed */ }
      return { ok: false, code: 'call_not_found' };
    }
    const prev = this.current();
    const port = outcome.port;
    session.port = port;
    session.bridge = bridge;
    const stats = newStats();
    session.stats = stats;
    session.uplink = new Uplink({
      encode: (frame) => {
        stats.ulPeak.add(frame);
        const encoded = bridge.encode(frame);
        if (!encoded) return null;
        stats.ulEncoded += 1;
        // The PLANET 1:1 payload is the prefix byte `00`, then the Opus packet (see `PLANET_SEND_PREFIX`).
        return withPlanetPrefix(encoded);
      },
      send: (packet) => {
        try { port.postMessage(packet); stats.ulSent += 1; } catch (error) { stats.ulErrors += 1; throw error; }
      },
      onQueued: (frames) => { stats.ulQueued += frames; },
    });
    session.phase = 'active';
    if (session.ringTimer) clearTimeout(session.ringTimer);
    session.ringTimer = null;
    // One pair of media records every 5 s for the first periodic ticks, then one pair at the end of the call.
    session.statsTimer = setInterval(() => {
      if (this.session !== session) return;
      session.statsTicks += 1;
      this.traceMedia(session, session.statsTicks === 1);
      if (session.statsTicks >= MEDIA_STATS_PERIODIC_LIMIT && session.statsTimer) { clearInterval(session.statsTimer); session.statsTimer = null; }
    }, MEDIA_STATS_INTERVAL_MS);
    session.statsTimer.unref();
    port.on('message', (event: { data: unknown }) => {
      if (this.session !== session || !session.bridge) return;
      const data = event.data;
      const packet = data instanceof Uint8Array ? data : data instanceof ArrayBuffer ? new Uint8Array(data) : null;
      if (!packet || packet.byteLength === 0 || packet.byteLength > 1500) return;
      stats.dlPackets += 1;
      // The payload is one prefix byte (any value) and an Opus packet; the prefix byte is always removed.
      const split = splitPlanetPrefix(packet);
      if (split.prefix === 'p00') stats.dlPrefix00 += 1;
      else if (split.prefix === 'p10') stats.dlPrefix10 += 1;
      else if (split.prefix === 'other') {
        stats.dlPrefixOther += 1;
        // The first 2 payloads with a prefix that linejs does not name: length and first 3 raw bytes (the prefix, the Opus TOC byte and the next byte). No sound.
        if (stats.dlPfxTraced < 2) {
          stats.dlPfxTraced += 1;
          const head = Array.from(packet.subarray(0, 3), (byte) => byte.toString(16).padStart(2, '0')).join('');
          this.trace(session.accountId, session.callId, 'voice', 'media_pfx', `n:${stats.dlPfxTraced}:len:${packet.byteLength}:b:${head}`);
        }
      }
      const pcm = session.bridge.decode(split.opus);
      if (!pcm) { stats.dlFailed += 1; return; }
      stats.dlDecoded += 1;
      stats.dlLastSamples = pcm.byteLength / 2;
      stats.dlPeak.add(pcm);
      this.stream.pushAudio(session.callId, pcm, OPUS_SAMPLE_RATE);
    });
    // A closed call port is the end of the call (the worker ended it, or it stopped).
    port.on('close', () => {
      if (this.session !== session) return;
      const before = this.current();
      this.closeSession(session);
      this.emit(before);
    });
    port.start();
    this.emit(prev);
    return { ok: true };
  }
}
