// The common shape of a voice route (OpenAI or local) that the voice service runs for one call.
import type { PlaybackHandlers, PlaybackSession } from '../official-line-call/index.js';

/** Opens a playback session that the caller supplies (the same shape as `MediaClient.startPlayback` without the device). */
export type OpenPlayback = (sampleRate: number, handlers: PlaybackHandlers) => PlaybackSession;

/** The group of a stage record. The service allows at most 20 records of each group for a call (`voice_trace_limited` names the rest). */
export type VoiceTraceKind = 'utterance' | 'reply' | 'tts' | 'error' | 'tool' | 'background' | 'other';

export interface VoiceRouteEvents {
  /** One bounded stage record: a fixed code and an optional fixed info (letters, digits and `_ . : -`). It never throws and never carries text or audio. */
  trace?(code: string, info?: string, kind?: VoiceTraceKind): void;
  /** The route asks to hang up the call. */
  hangUp(): void;
  /** The route ended by itself. Called one time. `code` follows the slug style of the audit codes. */
  end(code: string): void;
}

export interface VoiceRouteHandle {
  /** The sample rate that the route needs on the call stream. */
  readonly sampleRate: 16000 | 24000;
  /** Push one 20 ms frame of PCM16 mono at `sampleRate`. */
  pushAudio(pcm: Buffer): void;
  /** Stop the route and free its resources. Safe to call more than once. */
  stop(): Promise<void>;
  /** The call ends on an error: the call job of the route then fails with this code. The first code stays. */
  noteFailure?(code: string): void;
}

/** End codes that are a normal end of a call. They give no audit row. */
export const NORMAL_END_CODES: readonly string[] = ['voice_stopped', 'voice_session_limit', 'voice_call_ended'];
