// F9 通話的對外介面（M11，ARCHITECTURE〈模組化介面〉）。
export { NO_CALL, type CallPhase, type CallState } from './call-types.js';

/**
 * 錯誤代碼清單（ARCHITECTURE〈錯誤代碼〉）。
 * Target addition: `media_client_resource_invalid` (verification of `dist/line-media/v1` failed before a LineMedia.exe start).
 */
export const CALL_ERROR_CODES = [
  'call_not_found', 'call_not_ringing', 'call_not_active', 'call_action_failed', 'call_action_unavailable', 'call_watch_unavailable',
  'stream_hello_invalid', 'stream_hello_timeout', 'stream_token_invalid', 'stream_unavailable',
  'media_device_unavailable', 'media_unavailable', 'media_frame_invalid', 'media_failed', 'media_device_not_set', 'media_client_resource_invalid', 'media_voice_unavailable', 'media_queue_full',
] as const;
export type CallErrorCode = (typeof CALL_ERROR_CODES)[number];

export { CALL_PERMISSION_ACTIONS, CALL_PERMISSION_ERROR_CODES, callVisible, decideCallAction } from './call-policy.js';
export type { CallPermissionAction, CallPermissionDecision, CallPermissionErrorCode, CallPermissionInput } from './call-policy.js';
export { CALL_TOOL_ERROR_CODES, createCallTools } from './call-tools.js';
export type { CallLogEntry, CallStateView, CallToolAction, CallToolCaller, CallToolsDeps, OfficialLineCallTools } from './call-tools.js';
export { CALL_CONFIG } from './call-config.js';
export { resamplePcm16, splitFrames } from './audio-resample.js';
export { CallWatcher, nextCallState, pickCallChat, suppressLeftCall, type CallStatePort, type CallWatcherDeps, type ObservedCall, type ResolvedChat } from './call-watcher.js';
export {
  AUDIO_SAMPLE_RATES, audioFrameBytes, DEFAULT_SAMPLE_RATE, DEFAULT_VIDEO_FPS, encodeAudioFrame, encodeControl, encodeVideoFrame, FRAME_KIND,
  MAX_JPEG_BYTES, parseHello, type AudioSampleRate, type StreamControl, type StreamHello,
} from './stream-frame.js';
export { StreamTokens } from './stream-token.js';
export {
  createMediaClient, encodePlayFrame, isValidMediaName, MAX_MEDIA_FRAME_BYTES, normalizeSpeechText, parseDeviceList, parseLevel, parseMediaFrames,
  parsePlaybackEvent, parseSpeechFrames, parseVoiceList, type AudioDevice, type MediaClient, type MediaClientConfig,
  type MediaFrame, type MediaStream, type MediaStreamOptions, type PlaybackEvent, type PlaybackHandlers, type PlaybackSession,
  type SpeechFrame, type SpeechHandlers, type SpeechSession, type Voice,
} from './media-client.js';
export { acceptUpgrade, CALL_STREAM_HOST, CALL_STREAM_PATH, CallStreamServer, type CallStreamLog, type CallStreamServerOptions } from './stream-server.js';
export { verifyCallMediaResources } from './resources.js';
export type { CallMediaResources } from './resources.js';
