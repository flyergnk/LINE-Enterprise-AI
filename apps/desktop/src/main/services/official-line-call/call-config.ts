// Assembly values of the call feature. They are the values of CALL_CONFIG of LineBridge (src/main/index.ts).
// The call components take these values as configuration. The assembly point passes them in.
export const CALL_CONFIG = {
  /** Port of the local call stream server (127.0.0.1, path /call-stream). */
  streamPort: 38572,
  /** One call state read each 2 s. */
  watchIntervalMs: 2_000,
  /** Limit of one LineUia call_state request. */
  readTimeoutMs: 8_000,
  /** Limit of one LineUia call_action request (a group join opens the chat, joins, checks and waits for the call window: about 20 s). */
  actionTimeoutMs: 30_000,
  /** A call event must be this recent when a call title matches more than one chat. */
  callEventWindowMs: 10 * 60_000,
  /** Process name and window classes that LineMedia.exe captures. */
  mediaProcessName: 'LineCall',
  mediaWindowClasses: ['VoiceCallWindow', 'GroupCallWindow', 'VideoCallWindow_QMLTYPE_75'],
  /** Length of the level test of a capture device. */
  mediaLevelMs: 3_000,
} as const;
