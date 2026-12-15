// Local route of the call voice service: segmenter -> whisper-server -> Agent turn -> Windows speech -> playback.
// The sound and the text stay in this computer except the Agent turn. Nothing is logged or kept after the call.
import { normalizeSpeechText, type MediaClient, type PlaybackSession, type SpeechSession } from '../official-line-call/index.js';
import { CallAgentError, splitHangUp, type CallAgent } from './call-agent.js';
import type { VoiceRouteEvents, VoiceRouteHandle } from './route-types.js';
import { UtteranceSegmenter } from './segmenter.js';
import { WhisperError, type WhisperServer, type WhisperStartOptions } from './whisper-server.js';

const LOCAL_SAMPLE_RATE = 16000;
const PLAYBACK_SAMPLE_RATE = 48000;

export interface LocalRouteOptions {
  media: MediaClient;
  outputDevice: string;
  /** A voice name from the voice list, or `default`. */
  ttsVoice: string;
  whisper: Pick<WhisperServer, 'start' | 'transcribe' | 'stop'>;
  whisperStart: WhisperStartOptions;
  agent: CallAgent;
  events: VoiceRouteEvents;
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
  const playback: PlaybackSession = options.media.startPlayback(options.outputDevice, PLAYBACK_SAMPLE_RATE, {
    onIdle: () => { playbackIdle = true; maybeHangUp(); },
    onError: (code) => { if (!stopped) fail(code); },
    onExit: () => { if (!stopped) fail('media_failed'); },
  });
  const speech: SpeechSession = options.media.startSpeech(options.ttsVoice, PLAYBACK_SAMPLE_RATE, {
    onAudio: (pcm) => { if (stopped || utterancesEnded + 1 <= muteUpTo) return; playbackIdle = false; playback.write(pcm); },
    onUtteranceEnd: () => { utterancesEnded += 1; maybeHangUp(); },
    onError: (code) => { if (!stopped) fail(code); },
    onExit: () => { if (!stopped) fail('media_failed'); },
  });

  // Recognition. The server starts one time for the call; an utterance waits for it.
  const whisperReady = options.whisper.start(options.whisperStart);
  whisperReady.catch((error: unknown) => { if (!stopped) fail(codeOf(error)); });

  // Turns. The text of an utterance that comes while a turn runs waits and goes with the next turn (joined with a line break).
  let queued = '';
  let turnRunning = false;
  const runTurns = async (): Promise<void> => {
    if (turnRunning) return;
    turnRunning = true;
    try {
      while (queued && !stopped) {
        const text = queued;
        queued = '';
        const reply = splitHangUp(await options.agent.reply(text, abort.signal));
        if (stopped) return;
        // A pending goodbye stays pending (also after a barge-in): the caller wanted to end the call.
        if (reply.hangUp) hangUpPending = true;
        // The media program ignores a text that is empty after the normalization and sends no utterance end: do not count it.
        if (normalizeSpeechText(reply.text) !== '') { spoken += 1; speech.speak(reply.text); }
        else maybeHangUp();
      }
    } catch (error) {
      if (!stopped) fail(codeOf(error));
    } finally {
      turnRunning = false;
    }
  };

  let chain: Promise<void> = Promise.resolve();
  const onUtterance = (pcm: Buffer): void => {
    chain = chain.then(async () => {
      if (stopped) return;
      try {
        await whisperReady;
        const text = (await options.whisper.transcribe(pcm, abort.signal)).trim();
        if (!text || stopped) return;
        queued = queued ? `${queued}\n${text}` : text;
        void runTurns();
      } catch (error) {
        if (!stopped) fail(codeOf(error));
      }
    });
  };

  const segmenter = new UtteranceSegmenter({
    // Barge-in: drop the audio that is not played and the audio that the synthesis still sends.
    // A pending goodbye is kept: the call ends after the playback is idle.
    onSpeechStart: () => { muteUpTo = spoken; playback.flush(); },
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
