// The call voice service (docs/architecture/official-line-call-voice.md).
// It answers an allowed voice call that nobody answers within the answer delay, connects to the call stream as a client,
// runs the selected route (OpenAI or local) and ends cleanly. It calls the call tools as the principal `internal:voice`.
// No audio, no transcript, no reply text and no key is logged, audited or kept. Failures are reported as codes only.
import os from 'node:os';
import WebSocket from 'ws';
import {
  OFFICIAL_LINE_ANSWER_CALL_TOOL_NAME, OFFICIAL_LINE_HANG_UP_TOOL_NAME, OFFICIAL_LINE_OPEN_CALL_STREAM_TOOL_NAME,
} from '@line-agent/contracts';
import { McpDomainError } from '@line-agent/database';
import type { CallState, MediaClient, OfficialLineCallTools } from '../official-line-call/index.js';
import { MEDIA_STATS_INTERVAL_MS, MEDIA_STATS_PERIODIC_LIMIT, PeakMeter, statCount } from '../official-line-call/media-stats.js';
import { createCallAgent, CallAgentError, type CallAgent, type CallAgentDeps } from './call-agent.js';
import { startLocalRoute } from './local-route.js';
import { WarmCallAgent } from './warm-call-agent.js';
import { startOpenAiRoute } from './openai-route.js';
import { NORMAL_END_CODES, type OpenPlayback, type VoiceRouteHandle, type VoiceTraceKind } from './route-types.js';
import type { VoiceDownloads } from './voice-downloads.js';
import type { VoiceItemId } from './voice-pins.js';
import { OpenAiVoiceKey, VOICE_PRINCIPAL_ID, type VoiceSettings } from './voice-settings.js';
import { appWhisper, type SharedWhisper } from './shared-whisper.js';
import type { WhisperBackend, WhisperServer } from './whisper-server.js';

/** Codes of the call tool guard: the tool refused before it acted in LINE, so the wiring wrote no action row. */
const GUARD_CODES: readonly string[] = ['call_watch_unavailable', 'call_not_found', 'call_not_active', 'call_not_ringing', 'call_invalid_input'];
const ANSWER_ACTIVE_WAIT_MS = 10_000;
const ANSWER_ACTIVE_POLL_MS = 250;
const STREAM_READY_TIMEOUT_MS = 5_000;
/** At most this many utterance, reply, tts and error stage rows for one call. */
const TRACE_GROUP_LIMIT = 20;
/** Close reasons of the call stream server that a client may read as an end code. */
const REASON_PATTERN = /^[a-z_]{1,40}$/;

export interface VoiceServiceDeps {
  /** The call tools of the wiring. */
  tools: OfficialLineCallTools;
  media: MediaClient;
  settings: { getVoiceSettings(): Promise<VoiceSettings>; getCaptureDevice(): Promise<string | null> };
  key: Pick<OpenAiVoiceKey, 'read'>;
  /** `verify` checks the SHA-256 of a model (cached for the app run); `path` gives null for a file that fails the check. */
  downloads: Pick<VoiceDownloads, 'path'> & { verify?(item: VoiceItemId): Promise<unknown> };
  /** The global Agent persona description. */
  persona(): Promise<string>;
  /** The greeting that the route speaks once at the start (the Agent account call gives it). Absent: no greeting and no record. Empty: no greeting (`voice_greeting_skipped`). */
  greeting?(): Promise<string>;
  /** The Primary Admin account id (null when none). */
  accountId(): Promise<string | null>;
  agent: CallAgentDeps;
  /**
   * The warm call Agent (the Agent account call): the service keeps one Claude process of the Primary Admin call ready and starts a new one after each call.
   * Absent: no warm process (the official LINE call has none).
   */
  warm?: {
    agentAccountId(): Promise<string | null>;
    primaryAdminMid(): Promise<string | null>;
    /** One stage record outside a call (fixed code, fixed info). */
    trace(code: string, info?: string): void;
  };
  /** The current call state of the watcher. */
  currentState(): CallState;
  /** A bounded machine slug of a failure (codes only). */
  onFailure(slug: string, error?: unknown): void;
  /** One bounded stage record of an incoming call (a fixed code and an optional fixed info). The Agent account call gives it; it never throws into the service. */
  onTrace?(callId: string, code: string, info?: string): void;
  /**
   * The playback of the caller. An Agent account call gives its uplink here, so the route plays into the call and not on a sound device.
   * With it, the checks of the output and capture devices do not apply and the call never uses `LineMedia.exe play`.
   */
  openPlayback?: OpenPlayback;
  /** Test hooks. */
  connectStream?: (url: string) => WebSocket;
  createWhisper?: () => Pick<WhisperServer, 'start' | 'transcribe' | 'transcribeDetailed' | 'stop'> & { readonly backend?: WhisperBackend };
  /** The shared whisper owner (default: the one of the app). Every service of the app uses the same owner. */
  whisperHub?: Pick<SharedWhisper, 'acquire' | 'cleanupOnce'>;
}

interface Session {
  callId: string;
  abort: AbortController;
  socket: WebSocket | null;
  route: VoiceRouteHandle | null;
  /** The Agent of the local route (it holds the call job). Null before the route starts and for the OpenAI route. */
  agent: CallAgent | null;
  ended: boolean;
  /** The hang-up was sent (or tried) for this session: no second one. */
  hangUpTried: boolean;
  readyTimer: NodeJS.Timeout | null;
  startedAt: number;
  /** The time of the stream `ready` message (null before it). */
  readyAt: number | null;
  audioFirstTraced: boolean;
  traceCounts: Partial<Record<VoiceTraceKind, number>>;
  /** Counts of the call audio frames of the stream: received from the stream, and given to the route. No audio is kept. */
  wsFrames: number;
  routeFrames: number;
  routePeak: PeakMeter;
  statsTimer: NodeJS.Timeout | null;
  statsTicks: number;
}

/** Keeps only the characters that the audit detail allows. */
function slugCode(code: string): string {
  return code.replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 80) || 'unknown';
}

export class VoiceService {
  private stopped = false;
  /** The call id that was armed (timer or session): one try for each call. */
  private armedCallId: string | null = null;
  private armAbort: AbortController | null = null;
  private session: Session | null = null;
  private readonly work = new Set<Promise<void>>();

  private readonly warm: WarmCallAgent | null;

  constructor(private readonly deps: VoiceServiceDeps) {
    this.verifyLocalModel();
    this.stopLeftoverWhisper();
    const { warm, agent } = deps;
    this.warm = warm && agent.job
      ? new WarmCallAgent({
        runner: agent.runner, job: agent.job, provider: agent.provider, account: agent.account,
        voiceSettings: () => deps.settings.getVoiceSettings(), greeting: () => (deps.greeting ? deps.greeting() : Promise.resolve('')), persona: deps.persona,
        agentAccountId: warm.agentAccountId, primaryAdminMid: warm.primaryAdminMid, trace: warm.trace,
      })
      : null;
    // The warm process starts with the service (the feature switch is on and the service exists). It starts in the background.
    this.warm?.start();
  }

  /** A setting that the warm process depends on changed (model, route, provider, greeting, policy): the warm process is replaced. */
  refreshWarm(): void { this.warm?.refresh(); }

  /** One time at the start of the service (no call runs yet): ends a `whisper-server.exe` that an app crash left running. */
  private stopLeftoverWhisper(): void {
    void (async () => {
      try {
        // One cleanup for the whole app: a second service does not end the whisper process of the first. Both program variants are cleaned.
        for (const item of ['program', 'program-cuda'] as const) {
          const exePath = await this.deps.downloads.path(item);
          if (exePath) await (this.deps.whisperHub ?? appWhisper).cleanupOnce(exePath);
        }
      } catch { /* The same cleanup runs again before each whisper start. */ }
    })();
  }

  /**
   * The whisper program to start. With the setting `gpu` and the CUDA program installed, the CUDA program runs and the CPU program (when installed)
   * is the fallback for one start failure. Otherwise the CPU program runs. null: no program is installed.
   */
  private async whisperPrograms(settings: VoiceSettings): Promise<{ exePath: string; backend: 'cuda' | 'cpu'; fallback?: { exePath: string } } | null> {
    const cpu = await this.deps.downloads.path('program');
    const cuda = settings.whisperBackend === 'gpu' ? await this.deps.downloads.path('program-cuda') : null;
    if (cuda) return { exePath: cuda, backend: 'cuda', ...(cpu ? { fallback: { exePath: cpu } } : {}) };
    return cpu ? { exePath: cpu, backend: 'cpu' } : null;
  }

  /**
   * When the route is `local`, checks the selected model in the background, so the check is done before a call rings.
   * The service calls it at start and before it answers; the wiring method `verifyVoiceModel` calls it when the settings page changes the
   * route or the model.
   */
  verifyLocalModel(): void {
    void (async () => {
      try {
        const settings = await this.deps.settings.getVoiceSettings();
        if (settings.route === 'local') await this.deps.downloads.verify?.(settings.localModel);
      } catch { /* A failed check shows as `voice_local_not_installed` when a call rings. */ }
    })();
  }

  /** The watcher calls this at each change of the call state. */
  onCallChange(next: CallState, prev: CallState): void {
    if (this.stopped) return;
    // Another call, or no call: the old call ends here.
    if (prev.callId && prev.callId !== next.callId) this.cancelArm(prev.callId);
    if (this.session && (this.session.callId !== next.callId || next.phase !== 'active')) this.endSession(this.session, 'voice_call_ended');
    if (next.phase === 'none' || !next.callId) { this.cancelArm(null); return; }
    // A call that is active and that this service did not answer: the user answered it. The timer ends.
    if (next.phase === 'active' && !this.session && this.armAbort && this.answeringCallId !== next.callId) { this.cancelArm(next.callId); return; }
    if (next.phase === 'ringing' && next.media === 'voice' && next.chatType && next.chatId && this.armedCallId !== next.callId) {
      this.armedCallId = next.callId;
      this.track(this.waitAndAnswer(next.callId));
    }
  }

  /** Stops the service first and waits for the end of all sessions. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.stopAbort.abort();
    this.cancelArm(null);
    if (this.session) this.endSession(this.session, 'voice_stopped');
    while (this.work.size > 0) await Promise.allSettled([...this.work]);
    await this.warm?.stop().catch(() => undefined);
  }

  /** The call id of the answer that this service is making (from the answer tool call until the session exists). */
  private answeringCallId: string | null = null;
  /** Aborted by `stop()`: the hang-up calls use its signal. */
  private readonly stopAbort = new AbortController();
  /** The code of the last report of a check (precondition or settings read); null while the check passes. One audit row for a code. */
  private lastProblem: string | null = null;

  /** Writes one audit row when the code differs from the last one; `null` (the check passed) resets it. */
  private reportOnce(code: string | null, error?: unknown): void {
    if (code === this.lastProblem) return;
    this.lastProblem = code;
    if (code) this.fail(code, error);
  }

  /** The precondition code of the last check that did not pass; null while the check passes (or has not run). */
  private notReady: string | null = null;

  /**
   * Runs the precondition check now with the current voice settings (the settings page reads it). Route off gives null.
   * A failed read or an exception gives null: it writes no audit row and no stage record, and it does not change the cached code.
   */
  async checkReady(): Promise<string | null> {
    try {
      const settings = await this.deps.settings.getVoiceSettings();
      if (settings.route === 'off') return null;
      return await this.preconditionCode(settings);
    } catch { return null; }
  }

  /** Keeps the code for the view and writes one `voice_not_ready` stage record when the code changes. `null` (the check passed) clears it. */
  private noteNotReady(callId: string, code: string | null): void {
    if (code === this.notReady) return;
    this.notReady = code;
    if (code) this.trace(callId, 'voice_not_ready', slugCode(code).slice(0, 40));
  }

  private cancelArm(callId: string | null): void {
    if (callId !== null && this.armedCallId !== null && this.armedCallId !== callId) return;
    this.armAbort?.abort();
    this.armAbort = null;
  }

  private track(promise: Promise<void>): void {
    const tracked = promise.catch((error: unknown) => { this.deps.onFailure('official_line_call:voice:voice_internal_error', error); });
    this.work.add(tracked);
    void tracked.finally(() => { this.work.delete(tracked); });
  }

  private trace(callId: string, code: string, info?: string): void {
    try { this.deps.onTrace?.(callId, code, info); } catch { /* the record is an observer */ }
  }

  /** A stage record of a session. Each group (utterance, reply, tts, error) gives at most `TRACE_GROUP_LIMIT` rows for a call, then one `voice_trace_limited`. */
  private sessionTrace(session: Session, code: string, info?: string, kind: VoiceTraceKind = 'other'): void {
    // A result that comes after the end of the call is dropped: this one record is written after the end (it is the end of the sub-agent).
    if (session.ended && code !== 'voice_agent_background_dropped') return;
    if (kind !== 'other') {
      const count = (session.traceCounts[kind] ?? 0) + 1;
      session.traceCounts[kind] = count;
      if (count > TRACE_GROUP_LIMIT) {
        if (count === TRACE_GROUP_LIMIT + 1) this.trace(session.callId, 'voice_trace_limited', `group:${kind}`);
        return;
      }
    }
    this.trace(session.callId, slugCode(code).slice(0, 67), info);
  }

  /** One `media_route` record: `ws:<frames from the stream>:rt:<frames given to the route>:pk:<peak dBFS of the route audio>`. Counts and a level only. */
  private traceRouteMedia(session: Session): void {
    this.trace(session.callId, 'media_route', `ws:${statCount(session.wsFrames)}:rt:${statCount(session.routeFrames)}:pk:${session.routePeak.take()}`);
  }

  private fail(code: string, error?: unknown): void {
    this.deps.onFailure(`official_line_call:voice:${slugCode(code)}`, error);
  }

  private sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(done, ms);
      function done(): void { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); }
      signal.addEventListener('abort', done, { once: true });
    });
  }

  /** The code of a reason that stops the answer, or null when the preconditions hold. */
  private async preconditionCode(settings: VoiceSettings): Promise<string | null> {
    // An Agent account call plays into the call (no sound device): the device checks do not apply.
    if (!this.deps.openPlayback) {
      const output = settings.outputDevice;
      if (!output) return 'voice_output_device_invalid';
      const capture = await this.deps.settings.getCaptureDevice();
      if (!capture) return 'media_device_not_set';
      if (output === capture) return 'voice_output_device_invalid';
      // The output device must be in the device list. `default` counts only when the list has a default device.
      const list = await this.deps.media.listDevices();
      if (!list) return 'media_device_unavailable';
      const defaultId = list.find((device) => device.isDefault)?.id ?? null;
      if (output === 'default' ? defaultId === null : !list.some((device) => device.id === output)) return 'voice_output_device_invalid';
      // `default` is the system default device. Both names are resolved to device ids before they are compared.
      const resolve = (id: string): string | null => (id === 'default' ? defaultId : id);
      // Default capture records the whole system sound: the output device then must not be the default device.
      if (output === 'default' && capture === 'default') return 'voice_output_device_invalid';
      if (resolve(output) !== null && resolve(output) === resolve(capture)) return 'voice_output_device_invalid';
    }
    if (settings.route === 'openai') return (await this.deps.key.read()) === null ? 'voice_openai_key_missing' : null;
    if ((await this.whisperPrograms(settings)) === null || (await this.deps.downloads.path(settings.localModel)) === null) return 'voice_local_not_installed';
    // The local route runs its turns on Claude.
    if ((await this.deps.agent.provider()) !== 'claude') return 'voice_agent_provider_unsupported';
    const voices = await this.deps.media.listVoicesResult();
    if (!voices.ok) return voices.code;
    const culture = (voice: { culture: string }): string => voice.culture.toLowerCase();
    const voiceFound = settings.ttsVoice === 'default'
      ? voices.voices.some((voice) => culture(voice) === 'zh-tw') || voices.voices.some((voice) => culture(voice).startsWith('zh-'))
      : voices.voices.some((voice) => voice.name === settings.ttsVoice);
    return voiceFound ? null : 'media_voice_unavailable';
  }

  private async waitAndAnswer(callId: string): Promise<void> {
    const abort = new AbortController();
    this.armAbort = abort;
    // The first read gives the delay. The check and the session use the settings that are read again after the delay.
    let first: VoiceSettings;
    try { first = await this.deps.settings.getVoiceSettings(); }
    catch (error) { this.reportOnce('voice_settings_read_failed', error); return; }
    if (this.lastProblem === 'voice_settings_read_failed') this.lastProblem = null;
    if (first.route === 'off') { this.notReady = null; this.trace(callId, 'voice_route_off', 'read:first'); return; }
    this.trace(callId, 'voice_armed', `route:${first.route}`);
    // The check starts now and runs during the delay. The answer waits for it after the delay.
    if (first.route === 'local') void this.deps.downloads.verify?.(first.localModel)?.catch(() => undefined);
    await this.sleep(first.answerDelayMs, abort.signal);
    if (abort.signal.aborted || this.stopped) return;
    const state = this.deps.currentState();
    if (state.callId !== callId || state.phase !== 'ringing' || state.media !== 'voice' || !state.chatType || !state.chatId) {
      this.trace(callId, 'voice_call_not_ringing', state.callId !== callId ? 'call_changed' : `phase:${state.phase}`);
      return;
    }
    let settings: VoiceSettings;
    try { settings = await this.deps.settings.getVoiceSettings(); }
    catch (error) { this.reportOnce('voice_settings_read_failed', error); return; }
    if (settings.route === 'off') { this.notReady = null; this.trace(callId, 'voice_route_off', 'read:second'); return; }
    if (settings.route === 'local') await this.deps.downloads.verify?.(settings.localModel)?.catch(() => undefined);
    let problem: string | null;
    try { problem = await this.preconditionCode(settings); }
    catch (error) { this.reportOnce('voice_precondition_failed', error); return; }
    // The check ran: an exception code of an earlier check ends here.
    this.reportOnce(null);
    // A precondition code is a state of the settings or of the computer, not an error: no audit row. One stage record for a code, until the code changes or the check passes.
    this.noteNotReady(callId, problem);
    if (problem) { this.trace(callId, 'voice_not_configured', slugCode(problem).slice(0, 40)); return; }
    if (abort.signal.aborted || this.stopped) return;
    this.trace(callId, 'voice_calls_answer');
    // The permission check is the answer tool itself. A refusal ends the attempt with its code in the call log; it is no failure of the service.
    // `answeringCallId` stays set until the session exists: a state change to `active` in this time is the result of our answer.
    this.answeringCallId = callId;
    try {
      const answered = await this.callTool('answer', callId, abort.signal);
      // The arm was cancelled (the user answered, the call ended) or the service stopped: the result is no failure.
      if (abort.signal.aborted || this.stopped) return;
      if (answered !== 'ok') {
        // The call ended or was answered before the action: no failure.
        if (answered !== 'permission' && answered !== 'call_not_found' && !/not_ringing/.test(answered)) this.fail(answered);
        return;
      }
      if (!(await this.waitActive(callId, abort.signal))) {
        if (!abort.signal.aborted && !this.stopped) this.fail('voice_answer_not_active');
        return;
      }
      await this.startSession(callId, settings, abort.signal);
    } finally { this.answeringCallId = null; }
  }

  /** Calls one call tool as `internal:voice`. Gives `ok`, `permission` (refused by the permission check) or the error code. */
  private async callTool(action: 'answer' | 'hang_up', callId: string, signal: AbortSignal): Promise<string> {
    const name = action === 'answer' ? OFFICIAL_LINE_ANSWER_CALL_TOOL_NAME : OFFICIAL_LINE_HANG_UP_TOOL_NAME;
    try {
      const result = await this.deps.tools.call(name, { callId }, signal, { principalId: VOICE_PRINCIPAL_ID }) as { error?: { code?: string } } | undefined;
      return result?.error ? (result.error.code ?? 'call_action_failed') : 'ok';
    } catch (error) {
      if (error instanceof McpDomainError) return error.code === 'PERMISSION_DENIED' ? 'permission' : error.message;
      return 'call_action_failed';
    }
  }

  private async waitActive(callId: string, signal: AbortSignal): Promise<boolean> {
    const until = Date.now() + ANSWER_ACTIVE_WAIT_MS;
    for (;;) {
      const state = this.deps.currentState();
      if (state.callId === callId && state.phase === 'active') return true;
      if (state.callId !== callId || Date.now() >= until || signal.aborted || this.stopped) return false;
      await this.sleep(ANSWER_ACTIVE_POLL_MS, signal);
    }
  }

  private async startSession(callId: string, settings: VoiceSettings, armSignal: AbortSignal): Promise<void> {
    if (this.session || this.stopped || armSignal.aborted) return;
    const session: Session = { callId, abort: new AbortController(), socket: null, route: null, agent: null, ended: false, hangUpTried: false, readyTimer: null,
      startedAt: Date.now(), readyAt: null, audioFirstTraced: false, traceCounts: {}, wsFrames: 0, routeFrames: 0, routePeak: new PeakMeter(),
      statsTimer: null, statsTicks: 0 };
    this.session = session;
    // The media record `media_route` (frames from the stream, frames given to the route, peak level of the route audio): every 5 s for
    // the first periodic ticks, then once at the end of the session.
    session.statsTimer = setInterval(() => {
      if (session.ended) return;
      session.statsTicks += 1;
      this.traceRouteMedia(session);
      if (session.statsTicks >= MEDIA_STATS_PERIODIC_LIMIT && session.statsTimer) { clearInterval(session.statsTimer); session.statsTimer = null; }
    }, MEDIA_STATS_INTERVAL_MS);
    session.statsTimer.unref();
    // The answer is done: a later change of this call is handled by the session.
    this.armAbort = null;
    const state = this.deps.currentState();
    const sampleRate = settings.route === 'openai' ? 24000 : 16000;
    const opened = await (async () => {
      try {
        return await this.deps.tools.call(OFFICIAL_LINE_OPEN_CALL_STREAM_TOOL_NAME, { callId }, session.abort.signal, { principalId: VOICE_PRINCIPAL_ID }) as
          { url?: string; token?: string; error?: { code?: string } } | undefined;
      } catch (error) {
        return { error: { code: error instanceof McpDomainError ? error.message : 'stream_unavailable' } };
      }
    })();
    if (session.ended) return;
    if (!opened || opened.error || typeof opened.url !== 'string' || typeof opened.token !== 'string') {
      this.endSession(session, opened?.error?.code ?? 'stream_unavailable');
      return;
    }
    let socket: WebSocket;
    try { socket = (this.deps.connectStream ?? ((url) => new WebSocket(url, { perMessageDeflate: false })))(opened.url); }
    catch { this.endSession(session, 'stream_unavailable'); return; }
    session.socket = socket;
    const token = opened.token;
    const readyTimer = setTimeout(() => this.endSession(session, 'stream_hello_timeout'), STREAM_READY_TIMEOUT_MS);
    readyTimer.unref();
    session.readyTimer = readyTimer;
    socket.on('open', () => {
      socket.send(JSON.stringify({ type: 'hello', token, audio: { sampleRate } }));
    });
    socket.on('message', (data: WebSocket.RawData, isBinary: boolean) => {
      if (session.ended) return;
      if (!isBinary) {
        // The control messages: only `ready` and `end` matter. The text is not kept.
        let type: unknown;
        try { type = (JSON.parse(data.toString()) as { type?: unknown }).type; } catch { return; }
        if (type === 'ready' && !session.route && session.readyAt === null) {
          clearTimeout(readyTimer);
          session.readyAt = Date.now();
          this.sessionTrace(session, 'voice_stream_ready', `ms:${session.readyAt - session.startedAt}`);
          this.track(this.startRoute(session, settings, state));
        }
        else if (type === 'end') this.endSession(session, 'voice_call_ended');
        return;
      }
      const buffer = Buffer.isBuffer(data) ? data : Buffer.concat(Array.isArray(data) ? data : [Buffer.from(data)]);
      // Audio frame: kind 0x01, then 20 ms of PCM16. Video frames (0x02) are ignored.
      if (buffer.length > 1 && buffer[0] === 0x01) {
        if (!session.audioFirstTraced) {
          session.audioFirstTraced = true;
          this.sessionTrace(session, 'voice_audio_first', `ms:${Date.now() - (session.readyAt ?? session.startedAt)}`);
        }
        session.wsFrames += 1;
        if (session.route) {
          const pcm = buffer.subarray(1);
          session.routeFrames += 1;
          session.routePeak.add(pcm);
          session.route.pushAudio(pcm);
        }
      }
    });
    socket.on('close', (_code: number, reason: Buffer) => {
      clearTimeout(readyTimer);
      const text = reason.toString('utf8');
      const code = text === 'call_ended' ? 'voice_call_ended' : text === 'replaced' ? 'voice_stream_replaced'
        : text === 'hello_timeout' ? 'stream_hello_timeout'
        : REASON_PATTERN.test(text) ? text : 'voice_stream_closed';
      this.endSession(session, code);
    });
    socket.on('error', () => { this.endSession(session, 'stream_unavailable'); });
  }

  private async startRoute(session: Session, settings: VoiceSettings, state: CallState): Promise<void> {
    const events = {
      hangUp: () => { this.track(this.hangUp(session)); },
      end: (code: string) => { this.endSession(session, code); },
      trace: (code: string, info?: string, kind?: VoiceTraceKind) => { this.sessionTrace(session, code, info, kind); },
    };
    const startFailed = (code: string): void => {
      this.sessionTrace(session, code, 'stage:route_start');
      this.endSession(session, code);
    };
    const outputDevice = settings.outputDevice ?? '';
    const openPlayback = this.deps.openPlayback;
    try {
      // The greeting is read once for the call. A read that fails gives no greeting.
      let greeting = '';
      if (this.deps.greeting) {
        let readFailed = false;
        greeting = (await this.deps.greeting().catch(() => { readFailed = true; return ''; })).trim();
        if (greeting === '') this.sessionTrace(session, 'voice_greeting_skipped', readFailed ? 'reason:read_failed' : 'reason:empty');
      }
      if (settings.route === 'openai') {
        const apiKey = await this.deps.key.read();
        if (!apiKey) { startFailed('voice_openai_key_missing'); return; }
        const persona = await this.deps.persona().catch(() => '');
        if (session.ended) return;
        // An Agent account call has a call job provider: the route opens the job and gets the MCP tools. The official LINE call has none (hang_up only).
        const accountId = this.deps.agent.job ? await this.deps.accountId().catch(() => null) : null;
        if (session.ended) return;
        const jobIdentity = accountId && state.chatId ? { accountId, chatId: state.chatId, callId: session.callId } : null;
        session.route = startOpenAiRoute({ media: this.deps.media, outputDevice, ...(openPlayback ? { openPlayback } : {}), apiKey, model: settings.openaiModel, persona, ...(greeting ? { greeting } : {}), events,
          ...(this.deps.agent.job && jobIdentity ? { job: this.deps.agent.job, identity: jobIdentity } : {}) });
      } else {
        const programs = await this.whisperPrograms(settings);
        const modelPath = await this.deps.downloads.path(settings.localModel);
        if (!programs || !modelPath) { startFailed('voice_local_not_installed'); return; }
        const accountId = await this.deps.accountId();
        if (!accountId || !state.chatType || !state.chatId) { startFailed('voice_chat_unknown'); return; }
        const persona = await this.deps.persona().catch(() => '');
        const agent = await createCallAgent(this.warm ? { ...this.deps.agent, warm: this.warm } : this.deps.agent, { accountId, chatType: state.chatType, chatId: state.chatId, callId: session.callId }, persona, greeting,
          { trace: (code, info, kind) => this.sessionTrace(session, code, info, kind), model: settings.callAgentModel });
        session.agent = agent;
        if (session.ended) { agent.close(); return; }
        const whisper = (this.deps.createWhisper ?? (() => (this.deps.whisperHub ?? appWhisper).acquire()))();
        session.route = startLocalRoute({ media: this.deps.media, outputDevice, ...(openPlayback ? { openPlayback } : {}), ttsVoice: settings.ttsVoice, whisper,
          whisperStart: { ...programs, modelPath, threads: Math.max(1, Math.min(8, os.cpus().length)) }, agent, ...(greeting ? { greeting } : {}), events });
      }
    } catch (error) {
      const code = error instanceof CallAgentError ? error.code : 'voice_route_start_failed';
      this.sessionTrace(session, code, 'stage:route_start');
      this.endSession(session, code, error);
      return;
    }
    this.sessionTrace(session, 'voice_route_started', `route:${settings.route}`);
    // The session ended while the route started: stop the new route too.
    if (session.ended) await session.route?.stop();
  }

  private async hangUp(session: Session): Promise<void> {
    if (session.ended) return;
    session.hangUpTried = true;
    const result = await this.callTool('hang_up', session.callId, this.stopAbort.signal);
    // The call state changes after a hang up and ends the session. A refusal or an error ends it with the real code.
    // One audit row for a failed hang-up: when LINE failed, the wiring wrote `official_line_call:action:hang_up:<code>`, so the voice row is
    // skipped. A refusal by the permission check and a code of the tool guard (no action ran) have no wiring row, so the voice row stays.
    if (result !== 'ok') {
      this.endSession(session, result === 'permission' ? 'voice_hang_up_refused' : result, undefined, result !== 'permission' && !GUARD_CODES.includes(result));
    }
  }

  /** The route ended with an error while the call is still active: the caller must not stay in a silent call. Hang up one time. */
  private async hangUpAfterError(session: Session): Promise<void> {
    if (session.hangUpTried || this.stopped) return;
    session.hangUpTried = true;
    const state = this.deps.currentState();
    if (state.callId !== session.callId || state.phase !== 'active') return;
    // A failure of this hang-up is in the call log and in the wiring audit (action row).
    await this.callTool('hang_up', session.callId, this.stopAbort.signal);
  }

  /**
   * Ends the session one time: the route stops and the socket closes. The stream token ends with the call (the stream server revokes it). A code that is not a normal end gives one audit row
   * (`quiet`: no row, the wiring wrote it). After such an end, a call that is still active is hung up one time, once the route has stopped.
   * `voice_stream_replaced` keeps the call: another client took the stream over.
   */
  private endSession(session: Session, code: string, error?: unknown, quiet = false): void {
    if (session.ended) return;
    session.ended = true;
    session.abort.abort();
    if (session.readyTimer) clearTimeout(session.readyTimer);
    if (session.statsTimer) clearInterval(session.statsTimer);
    session.statsTimer = null;
    if (session.readyAt !== null) this.traceRouteMedia(session);
    if (this.session === session) this.session = null;
    // Before the stream was ready the real end code is the stage record of the stream; the end record follows for every session.
    if (session.readyAt === null) this.trace(session.callId, slugCode(code).slice(0, 67), 'stage:stream');
    this.trace(session.callId, `voice_session_end:${slugCode(code)}`.slice(0, 67), `ms:${Date.now() - session.startedAt}`);
    const normal = NORMAL_END_CODES.includes(code);
    if (!normal && !quiet) this.fail(code, error);
    const hangUpCall = !normal && code !== 'voice_stream_replaced';
    const route = session.route;
    session.route = null;
    const agent = session.agent;
    session.agent = null;
    // The call job of the Agent ends with the real code of an error end (a normal end completes it).
    if (!normal) { agent?.noteFailure?.(code); route?.noteFailure?.(code); }
    const socket = session.socket;
    session.socket = null;
    this.track((async () => {
      await route?.stop().catch(() => undefined);
      // The route closes the Agent when it stops. A route that never started leaves the Agent here; close is safe to repeat.
      agent?.close();
      try { socket?.close(1000, 'voice_end'); } catch { /* ignore */ }
      if (hangUpCall) await this.hangUpAfterError(session);
    })());
  }
}
