// The only entry of the call voice service module (docs/architecture/official-line-call-voice.md).
export { VoiceService, type VoiceServiceDeps } from './voice-service.js';
export {
  DEFAULT_VOICE_SETTINGS, isValidOpenAiKey, OPENAI_KEY_SECRET_NAME, OpenAiVoiceKey, VOICE_ANSWER_DELAY_MAX_MS, VOICE_LOCAL_MODELS,
  VOICE_OPENAI_MODELS, VOICE_PRINCIPAL_ID, VOICE_ROUTES, type VoiceSettingName, type VoiceSettings,
} from './voice-settings.js';
export { VoiceDownloads, type VoiceItemState, type VoiceItemStatus } from './voice-downloads.js';
export { detectNvidiaGpu, type GpuInfo } from './gpu-detect.js';
export type { CallAgentDeps, CallJobPlan, CallJobProvider } from './call-agent.js';
export { isCallResidentKey } from './call-agent.js';
export type { VoiceRoute } from './voice-types.js';
