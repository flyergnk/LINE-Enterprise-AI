// Shared types of the call voice service (OpenAI route and local route).
// The types carry no audio data, no text and no key.

/** The voice route that the user selects in settings. */
export type VoiceRoute = 'off' | 'openai' | 'local';

/** A sink that plays PCM16 mono audio to the voice output device. */
export interface AudioSink {
  /** Queue PCM16 mono audio for playback. */
  write(pcm16: Buffer): void;
  /** Drop all audio that was not played yet. */
  flush(): void;
  /** A new response item starts. The sink sets its played-ms counter to 0. */
  beginItem(itemId: string): void;
  /** Total ms of audio that the sink played since the last `beginItem` call. */
  playedMs(): number;
  /** Ms of audio that the sink wrote and did not play yet (written minus played). 0 when nothing waits. */
  queuedMs(): number;
  /** Register a callback. The sink calls it when all queued audio is played. */
  onIdle(cb: () => void): void;
}

/** Events that a voice session gives to its owner. */
export interface VoiceSessionEvents {
  /** The AI asks to end the call. The owner hangs up. */
  onHangUpRequest(): void;
  /** The session ended. Called one time. `code` follows the slug style of the audit codes. */
  onEnd(code: string): void;
  /** A non-fatal error. `code` follows the slug style of the audit codes. */
  onError(code: string): void;
  /** One bounded stage record (a fixed code, an optional fixed info, a group). The owner limits the count. */
  onTrace?(code: string, info?: string, kind?: 'utterance' | 'reply' | 'tts' | 'error' | 'tool' | 'other'): void;
}

/** Input for the instruction text of a call. */
export interface VoiceInstructions {
  /** The global Agent persona text. It can be empty. */
  persona: string;
  language: 'zh-TW';
}
