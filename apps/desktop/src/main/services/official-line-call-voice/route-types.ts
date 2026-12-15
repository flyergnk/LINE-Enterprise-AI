// The common shape of a voice route (OpenAI or local) that the voice service runs for one call.

export interface VoiceRouteEvents {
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
}

/** End codes that are a normal end of a call. They give no audit row. */
export const NORMAL_END_CODES: readonly string[] = ['voice_stopped', 'voice_session_limit', 'voice_call_ended'];
