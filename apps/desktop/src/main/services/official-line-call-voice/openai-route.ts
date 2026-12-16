// OpenAI route of the call voice service: OpenAiRealtimeSession plus a playback adapter on LineMedia.exe.
// No audio, no text and no key is logged here.
import type { MediaClient, PlaybackSession } from '../official-line-call/index.js';
import { OpenAiRealtimeSession, type RealtimeModel } from './openai-realtime.js';
import type { CallJobProvider } from './call-agent.js';
import { openOpenAiTools, type OpenToolsInput } from './openai-tools.js';
import { NORMAL_END_CODES, type OpenPlayback, type VoiceRouteEvents, type VoiceRouteHandle } from './route-types.js';
import type { AudioSink } from './voice-types.js';

const OPENAI_SAMPLE_RATE = 24000;
/** The played total can lag the written total by a few ms when the idle event comes. */
const IDLE_TOLERANCE_MS = 60;

export interface PlaybackSink extends AudioSink {
  /** The session calls this at a new response item: the played ms count from here. */
  beginItem(itemId: string): void;
  close(): void;
}

/**
 * AudioSink on a LineMedia playback session. The helper counts played ms from the start of its process and does not reset on flush or idle.
 * `writtenMs` is the total input ms that the sink wrote to the helper. The helper plays in order, so a new item starts after all written audio:
 * `beginItem` sets the base to `writtenMs`, and `playedMs()` is max(0, reported played - base). A flush drops the queued audio, so the written
 * total goes back to the last reported played total. An idle event counts only when the reported played total has reached the written total
 * (a stale idle that came before the last write does not count).
 */
export function createPlaybackSink(media: MediaClient, outputDevice: string, sampleRate: number, handlers: { onError(code: string): void },
  openPlayback?: OpenPlayback): PlaybackSink {
  const bytesPerMs = (sampleRate * 2) / 1000;
  let playedTotalMs = 0;
  let writtenMs = 0;
  let baseMs = 0;
  let closed = false;
  let idleCallback: (() => void) | null = null;
  const open: OpenPlayback = openPlayback ?? ((rate, playbackHandlers) => media.startPlayback(outputDevice, rate, playbackHandlers));
  const session: PlaybackSession = open(sampleRate, {
    // The played total never goes beyond the written total (a flush made the written total smaller than the helper count).
    onPlayed: (ms) => { playedTotalMs = ms; if (ms > writtenMs) writtenMs = ms; },
    onIdle: () => { if (writtenMs - playedTotalMs <= IDLE_TOLERANCE_MS) idleCallback?.(); },
    onError: (code) => { if (!closed) handlers.onError(code); },
    onExit: () => { if (!closed) handlers.onError('media_failed'); },
  });
  return {
    write: (pcm) => {
      if (closed) return;
      writtenMs += pcm.length / bytesPerMs;
      session.write(pcm);
    },
    beginItem: () => { baseMs = writtenMs; },
    flush: () => { if (closed) return; writtenMs = playedTotalMs; baseMs = Math.min(baseMs, writtenMs); session.flush(); },
    playedMs: () => Math.max(0, playedTotalMs - baseMs),
    queuedMs: () => Math.max(0, writtenMs - playedTotalMs),
    onIdle: (cb) => { idleCallback = cb; },
    close: () => { if (closed) return; closed = true; session.close(); },
  };
}

export interface OpenAiRouteOptions {
  media: MediaClient;
  outputDevice: string;
  /** The playback of the caller (the uplink of an Agent account call). Absent: `LineMedia.exe play` on `outputDevice`. */
  openPlayback?: OpenPlayback;
  apiKey: string;
  model: RealtimeModel;
  /** The global Agent persona description. It can be empty. */
  persona: string;
  /** The Agent account greeting. Absent or empty: no greeting. */
  greeting?: string;
  events: VoiceRouteEvents;
  /** The call job provider of an Agent account call. Absent (the official LINE call): `hang_up` only. */
  job?: CallJobProvider;
  /** The identity of the Agent account call. Absent: no call job. */
  identity?: { accountId: string; chatId: string; callId: string };
  /** Test hook for the MCP client. */
  toolsFetch?: OpenToolsInput['fetchImpl'];
}

export function startOpenAiRoute(options: OpenAiRouteOptions): VoiceRouteHandle {
  let ended = false;
  let failure: string | null = null;
  // The call job and the tools open at the same time as the socket connects. `opened` never rejects.
  const opened = openOpenAiTools({ job: options.job, identity: options.identity ?? null, ...(options.toolsFetch ? { fetchImpl: options.toolsFetch } : {}) });
  const finish = (code: string): void => {
    if (ended) return;
    ended = true;
    // The call job ends one time: `ok` for a normal end, else the real code of the first failure.
    if (!NORMAL_END_CODES.includes(code)) failure ??= code;
    // The abort stops the lists and the tool calls that run now. The job ends when it is open (at once when the lists are aborted).
    opened.abort();
    void opened.plan.then((plan) => plan?.finish(failure === null ? { ok: true } : { ok: false, code: failure })).catch(() => undefined);
    options.events.end(code);
  };
  const sink = createPlaybackSink(options.media, options.outputDevice, OPENAI_SAMPLE_RATE, { onError: (code) => session.stop(code) }, options.openPlayback);
  const session: OpenAiRealtimeSession = new OpenAiRealtimeSession({
    apiKey: options.apiKey,
    model: options.model,
    voice: 'marin',
    instructions: { persona: options.persona, language: 'zh-TW' },
    sink,
    ...(options.job && options.identity ? { toolsReady: opened.ready, toolsCollect: opened.collect } : {}),
    ...(options.greeting ? { greeting: options.greeting } : {}),
    events: {
      onHangUpRequest: () => { if (!ended) options.events.hangUp(); },
      onEnd: (code) => { sink.close(); finish(code); },
      // A non-fatal error of the session: the session decides if it ends. Only the code goes out.
      onError: () => undefined,
      onTrace: (code, info, kind) => { options.events.trace?.(code, info, kind); },
    },
  });
  session.start();
  return {
    sampleRate: OPENAI_SAMPLE_RATE,
    pushAudio: (pcm) => session.pushAudio(pcm),
    stop: async () => { session.stop('voice_stopped'); sink.close(); },
    noteFailure: (code) => { failure ??= code; },
  };
}
