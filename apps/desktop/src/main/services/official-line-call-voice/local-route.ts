// Local route of the call voice service: segmenter -> whisper-server -> Agent turn -> Windows speech -> playback.
// The sound and the text stay in this computer except the Agent turn. Nothing is logged or kept after the call.
import { normalizeSpeechText, type MediaClient, type PlaybackSession, type SpeechSession } from '../official-line-call/index.js';
import { CallAgentError, splitHangUp, type CallAgent } from './call-agent.js';
import type { OpenPlayback, VoiceRouteEvents, VoiceRouteHandle, VoiceTraceKind } from './route-types.js';
import { UtteranceSegmenter } from './segmenter.js';
import { judgeWhisperResult } from './whisper-filter.js';
import { WhisperError, type WhisperBackend, type WhisperServer, type WhisperStartOptions } from './whisper-server.js';

const LOCAL_SAMPLE_RATE = 16000;
const PLAYBACK_SAMPLE_RATE = 48000;
const AGENT_ECHO_GUARD_MS = 400;

export interface LocalRouteOptions {
  media: MediaClient;
  outputDevice: string;
  /** The playback of the caller (the uplink of an Agent account call). Absent: `LineMedia.exe play` on `outputDevice`. */
  openPlayback?: OpenPlayback;
  /** A voice name from the voice list, or `default`. */
  ttsVoice: string;
  whisper: Pick<WhisperServer, 'start' | 'transcribeDetailed' | 'stop'> & { readonly backend?: WhisperBackend };
  whisperStart: WhisperStartOptions;
  agent: CallAgent;
  events: VoiceRouteEvents;
  /** The Agent account greeting: the route speaks it once at the start, before it listens. Absent or empty: no greeting. */
  greeting?: string;
}

function codeOf(error: unknown): string {
  if (error instanceof WhisperError || error instanceof CallAgentError) return error.code;
  return 'voice_local_failed';
}

export function startLocalRoute(options: LocalRouteOptions): VoiceRouteHandle {
  const abort = new AbortController();
  let ended = false;
  let stopped = false;
  const finish = (code: string): void => {
    if (ended) return;
    ended = true;
    options.events.end(code);
  };

  // Playback and speech.
  let playbackIdle = true;
  let lastAgentAudioAt = 0;
  // Counters: `spoken` speak() calls, `utterancesEnded` utterance ends. The synthesis answers in order, so the audio that comes now belongs to
  // utterance number utterancesEnded + 1. A barge-in drops the audio of every utterance up to `muteUpTo` (the count at the barge-in).
  let spoken = 0;
  let utterancesEnded = 0;
  let muteUpTo = 0;
  let hangUpPending = false;
  const isSpeaking = (): boolean => spoken > utterancesEnded;
  const maybeHangUp = (): void => {
    if (hangUpPending && !isSpeaking() && playbackIdle && !stopped) { hangUpPending = false; options.events.hangUp(); }
  };
  const fail = (code: string): void => { void stop(code); };
  const trace = (code: string, info?: string, kind?: VoiceTraceKind): void => {
    try { options.events.trace?.(code, info, kind); } catch { /* the record is an observer */ }
  };
  // Time of each `speak()` call, by utterance number (1-based). The first audio of the utterance gives the start latency of the speech.
  const speakAt = new Map<number, number>();
  const routeStartedAt = Date.now();
  // The greeting is the first speak() call, so it is utterance number 1. It is pending until its first audio plays,
  // and open until its utterance ends. While it is open, a barge-in does not cut it (the caller audio is still kept and transcribed).
  const greeting = (options.greeting ?? '').trim();
  const hasGreeting = greeting !== '' && normalizeSpeechText(greeting) !== '';
  let greetingPending = hasGreeting;
  let greetingOpen = hasGreeting;
  const dropGreeting = (reason: string): void => {
    if (!greetingPending) return;
    greetingPending = false;
    trace('voice_greeting_skipped', `reason:${reason}`);
    options.agent.dropGreeting?.();
  };
  /** The greeting closes when its synthesis ended (utterance 1) and the playback queue is empty (the last frame left the uplink). */
  const closeGreeting = (): void => { if (greetingOpen && utterancesEnded >= 1 && playbackIdle) greetingOpen = false; };
  if (greeting !== '' && !hasGreeting) { trace('voice_greeting_skipped', 'reason:normalized_empty'); options.agent.dropGreeting?.(); }
  /** The number of an Agent reply (the greeting is not counted). */
  const replyNumber = (number: number): number => number - (hasGreeting ? 1 : 0);
  const openPlayback: OpenPlayback = options.openPlayback ?? ((rate, handlers) => options.media.startPlayback(options.outputDevice, rate, handlers));
  const playback: PlaybackSession = openPlayback(PLAYBACK_SAMPLE_RATE, {
    onIdle: () => { playbackIdle = true; lastAgentAudioAt = Date.now(); closeGreeting(); maybeHangUp(); },
    onError: (code) => { if (!stopped) { trace(code, 'stage:playback', 'error'); fail(code); } },
    onExit: () => { if (!stopped) { trace('media_failed', 'stage:playback', 'error'); fail('media_failed'); } },
  });
  const speech: SpeechSession = options.media.startSpeech(options.ttsVoice, PLAYBACK_SAMPLE_RATE, {
    onAudio: (pcm) => {
      if (stopped || utterancesEnded + 1 <= muteUpTo) return;
      const number = utterancesEnded + 1;
      const startedAt = speakAt.get(number);
      if (startedAt !== undefined) {
        speakAt.delete(number);
        if (hasGreeting && number === 1) { greetingPending = false; trace('voice_greeting_play', `ms:${Date.now() - routeStartedAt}`, 'tts'); }
        else trace('voice_tts_play', `n:${replyNumber(number)}:ms:${Date.now() - startedAt}`, 'tts');
      }
      playbackIdle = false;
      lastAgentAudioAt = Date.now();
      playback.write(pcm);
    },
    onUtteranceEnd: () => {
      utterancesEnded += 1;
      speakAt.delete(utterancesEnded);
      // The greeting ended without audio: it was dropped.
      // The synthesis of the greeting ended; the greeting stays protected until the playback queue is empty (the frames play in real time).
      if (hasGreeting && utterancesEnded === 1) { dropGreeting('dropped'); closeGreeting(); }
      maybeHangUp();
    },
    onError: (code) => { if (!stopped) { trace(code, greetingPending ? 'stage:greeting' : 'stage:tts', 'tts'); fail(code); } },
    onExit: () => { if (!stopped) { trace('media_failed', 'stage:tts', 'tts'); fail('media_failed'); } },
  });

  // The greeting: spoken at once, without waiting for the caller or for whisper. The caller audio that comes while it plays is handled like audio during any Agent speech.
  if (hasGreeting) { spoken += 1; speakAt.set(spoken, Date.now()); speech.speak(greeting); }

  // Recognition. The server starts one time for the call; an utterance waits for it.
  const whisperStartedAt = Date.now();
  const whisperReady = options.whisper.start(options.whisperStart);
  whisperReady.then(() => { if (!stopped) trace('voice_whisper_ready', `ms:${Date.now() - whisperStartedAt}:be:${options.whisper.backend ?? 'cpu'}`); }, () => undefined);
  whisperReady.catch((error: unknown) => { if (!stopped) { trace(codeOf(error), 'stage:whisper', 'error'); fail(codeOf(error)); } });

  // Turns. The text of an utterance that comes while a turn runs waits and goes with the next turn (joined with a line break).
  let queued = '';
  let turnRunning = false;
  let turns = 0;
  let utteranceCount = 0;
  const runTurns = async (): Promise<void> => {
    if (turnRunning) return;
    turnRunning = true;
    try {
      while (queued && !stopped) {
        const text = queued;
        queued = '';
        turns += 1;
        const turn = turns;
        const turnStartedAt = Date.now();
        let raw: string;
        try { raw = await options.agent.reply(text, abort.signal); }
        catch (error) { if (!stopped) trace(codeOf(error), `n:${turn}:stage:agent`, 'reply'); throw error; }
        const reply = splitHangUp(raw);
        if (stopped) return;
        trace('voice_agent_reply', `n:${turn}:ms:${Date.now() - turnStartedAt}`, 'reply');
        // A pending goodbye ends the call after the playback is idle. A barge-in clears it (the caller is answered).
        if (reply.hangUp) hangUpPending = true;
        // The media program ignores a text that is empty after the normalization and sends no utterance end: do not count it.
        if (normalizeSpeechText(reply.text) !== '') { spoken += 1; speakAt.set(spoken, Date.now()); speech.speak(reply.text); }
        else { trace('voice_reply_empty', `n:${turn}`, 'reply'); maybeHangUp(); }
      }
    } catch (error) {
      if (!stopped) fail(codeOf(error));
    } finally {
      turnRunning = false;
    }
  };

  let chain: Promise<void> = Promise.resolve();
  const onUtterance = (pcm: Buffer, durationMs: number, reason?: 'max'): void => {
    utteranceCount += 1;
    const index = utteranceCount;
    // The segmenter closed an utterance (before whisper runs). The record has the number and the length only.
    trace('voice_utterance_cut', `n:${index}:ms:${Math.max(0, Math.round(durationMs))}${reason ? `:r:${reason}` : ''}`, 'utterance');
    chain = chain.then(async () => {
      if (stopped) return;
      try {
        await whisperReady;
        const startedAt = Date.now();
        const result = await options.whisper.transcribeDetailed(pcm, abort.signal);
        if (stopped) return;
        const info = `n:${index}:ms:${Date.now() - startedAt}`;
        const judged = judgeWhisperResult(result);
        // A result that the engine made out of noise never goes to the Agent. The record has the reason code only.
        if (!judged.keep) { trace(judged.reason === 'empty' ? 'voice_utterance_empty' : 'voice_utterance_dropped', judged.reason === 'empty' ? info : `${info}:r:${judged.reason}`, 'utterance'); return; }
        const text = judged.text;
        trace('voice_utterance', info, 'utterance');
        queued = queued ? `${queued}\n${text}` : text;
        void runTurns();
      } catch (error) {
        if (!stopped) { trace(codeOf(error), `n:${index}:stage:whisper`, 'utterance'); fail(codeOf(error)); }
      }
    });
  };

  const segmenter = new UtteranceSegmenter({
    // Barge-in: drop the audio that is not played and the audio that the synthesis still sends.
    // The greeting is not interrupted: while it is open, the caller speech is kept and transcribed but nothing is cut.
    // A caller who speaks over the goodbye is answered: the pending hang-up is cleared before the flush (the flush idle must not hang up).
    onSpeechStart: () => {
      if (greetingOpen) return;
      if (hangUpPending) { hangUpPending = false; trace('voice_hangup_cancelled', undefined, 'other'); }
      muteUpTo = spoken; lastAgentAudioAt = Date.now(); playback.flush();
    },
    // Echo guard: while the Agent speaks and for 400 ms after its last frame, a start needs a higher level.
    guard: () => !playbackIdle || isSpeaking() || Date.now() - lastAgentAudioAt < AGENT_ECHO_GUARD_MS,
    onUtterance,
  });

  async function stop(code = 'voice_stopped'): Promise<void> {
    if (stopped) return;
    stopped = true;
    abort.abort();
    segmenter.reset();
    speech.close();
    playback.close();
    options.agent.close();
    await options.whisper.stop().catch(() => undefined);
    finish(code);
  }

  return {
    sampleRate: LOCAL_SAMPLE_RATE,
    pushAudio: (pcm) => { if (!stopped) segmenter.push(pcm); },
    stop: () => stop(),
  };
}
