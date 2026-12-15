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
import { createCallAgent, CallAgentError, type CallAgentDeps } from './call-agent.js';
import { startLocalRoute } from './local-route.js';
import { startOpenAiRoute } from './openai-route.js';
import { NORMAL_END_CODES, type VoiceRouteHandle } from './route-types.js';
import type { VoiceDownloads } from './voice-downloads.js';
import type { VoiceItemId } from './voice-pins.js';
import { OpenAiVoiceKey, VOICE_PRINCIPAL_ID, type VoiceSettings } from './voice-settings.js';
import { stopLeftoverWhisper, WhisperServer } from './whisper-server.js';

/** Codes of the call tool guard: the tool refused before it acted in LINE, so the wiring wrote no action row. */
const GUARD_CODES: readonly string[] = ['call_watch_unavailable', 'call_not_found', 'call_not_active', 'call_not_ringing', 'call_invalid_input'];
const ANSWER_ACTIVE_WAIT_MS = 10_000;
const ANSWER_ACTIVE_POLL_MS = 250;
const STREAM_READY_TIMEOUT_MS = 5_000;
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
  /** The Primary Admin account id (null when none). */
  accountId(): Promise<string | null>;
  agent: CallAgentDeps;
  /** The current call state of the watcher. */
  currentState(): CallState;
  /** A bounded machine slug of a failure (codes only). */
  onFailure(slug: string, error?: unknown): void;
  /** Test hooks. */
  connectStream?: (url: string) => WebSocket;
  createWhisper?: () => Pick<WhisperServer, 'start' | 'transcribe' | 'stop'>;
}

interface Session {
  callId: string;
  abort: AbortController;
  socket: WebSocket | null;
  route: VoiceRouteHandle | null;
  ended: boolean;
  /** The hang-up was sent (or tried) for this session: no second one. */
  hangUpTried: boolean;
  readyTimer: NodeJS.Timeout | null;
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

  constructor(private readonly deps: VoiceServiceDeps) {
    this.verifyLocalModel();
    this.stopLeftoverWhisper();
  }

  /** One time at the start of the service (no call runs yet): ends a `whisper-server.exe` that an app crash left running. */
  private stopLeftoverWhisper(): void {
    void (async () => {
      try {
        const exePath = await this.deps.downloads.path('program');
        if (exePath) await stopLeftoverWhisper(exePath);
      } catch { /* The same cleanup runs again before each whisper start. */ }
    })();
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
    if (settings.route === 'openai') return (await this.deps.key.read()) === null ? 'voice_openai_key_missing' : null;
    if ((await this.deps.downloads.path('program')) === null || (await this.deps.downloads.path(settings.localModel)) === null) return 'voice_local_not_installed';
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
    if (first.route === 'off') return;
    // The check starts now and runs during the delay. The answer waits for it after the delay.
    if (first.route === 'local') void this.deps.downloads.verify?.(first.localModel)?.catch(() => undefined);
    await this.sleep(first.answerDelayMs, abort.signal);
    if (abort.signal.aborted || this.stopped) return;
    const state = this.deps.currentState();
    if (state.callId !== callId || state.phase !== 'ringing' || state.media !== 'voice' || !state.chatType || !state.chatId) return;
    let settings: VoiceSettings;
    try { settings = await this.deps.settings.getVoiceSettings(); }
    catch (error) { this.reportOnce('voice_settings_read_failed', error); return; }
    if (settings.route === 'off') return;
    if (settings.route === 'local') await this.deps.downloads.verify?.(settings.localModel)?.catch(() => undefined);
    let problem: string | null;
    try { problem = await this.preconditionCode(settings); }
    catch (error) { this.reportOnce('voice_precondition_failed', error); return; }
    // One audit row for a code, until the code changes or the check passes (a call storm must not fill the audit).
    this.reportOnce(problem);
    if (problem) return;
    if (abort.signal.aborted || this.stopped) return;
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
    const session: Session = { callId, abort: new AbortController(), socket: null, route: null, ended: false, hangUpTried: false, readyTimer: null };
    this.session = session;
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
        if (type === 'ready' && !session.route) { clearTimeout(readyTimer); this.track(this.startRoute(session, settings, state)); }
        else if (type === 'end') this.endSession(session, 'voice_call_ended');
        return;
      }
      const buffer = Buffer.isBuffer(data) ? data : Buffer.concat(Array.isArray(data) ? data : [Buffer.from(data)]);
      // Audio frame: kind 0x01, then 20 ms of PCM16. Video frames (0x02) are ignored.
      if (buffer.length > 1 && buffer[0] === 0x01) session.route?.pushAudio(buffer.subarray(1));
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
    };
    const outputDevice = settings.outputDevice!;
    try {
      if (settings.route === 'openai') {
        const apiKey = await this.deps.key.read();
        if (!apiKey) { this.endSession(session, 'voice_openai_key_missing'); return; }
        const persona = await this.deps.persona().catch(() => '');
        if (session.ended) return;
        session.route = startOpenAiRoute({ media: this.deps.media, outputDevice, apiKey, model: settings.openaiModel, persona, events });
      } else {
        const exePath = await this.deps.downloads.path('program');
        const modelPath = await this.deps.downloads.path(settings.localModel);
        if (!exePath || !modelPath) { this.endSession(session, 'voice_local_not_installed'); return; }
        const accountId = await this.deps.accountId();
        if (!accountId || !state.chatType || !state.chatId) { this.endSession(session, 'voice_chat_unknown'); return; }
        const persona = await this.deps.persona().catch(() => '');
        const agent = await createCallAgent(this.deps.agent, { accountId, chatType: state.chatType, chatId: state.chatId }, persona);
        if (session.ended) { agent.close(); return; }
        const whisper = (this.deps.createWhisper ?? (() => new WhisperServer()))();
        session.route = startLocalRoute({ media: this.deps.media, outputDevice, ttsVoice: settings.ttsVoice, whisper,
          whisperStart: { exePath, modelPath, threads: Math.max(1, Math.min(8, os.cpus().length)) }, agent, events });
      }
    } catch (error) {
      this.endSession(session, error instanceof CallAgentError ? error.code : 'voice_route_start_failed', error);
      return;
    }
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
    if (this.session === session) this.session = null;
    const normal = NORMAL_END_CODES.includes(code);
    if (!normal && !quiet) this.fail(code, error);
    const hangUpCall = !normal && code !== 'voice_stream_replaced';
    const route = session.route;
    session.route = null;
    const socket = session.socket;
    session.socket = null;
    this.track((async () => {
      await route?.stop().catch(() => undefined);
      try { socket?.close(1000, 'voice_end'); } catch { /* ignore */ }
      if (hangUpCall) await this.hangUpAfterError(session);
    })());
  }
}
