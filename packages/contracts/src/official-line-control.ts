import { z } from 'zod';
import { ChatTypeSchema } from './account.js';
import { CLAUDE_MODEL_ALIASES } from './agent-models.js';

/**
 * Official LINE control, desktop settings page (docs/architecture/official-line-control.md, 介面). These schemas are for the renderer IPC only.
 * No MCP tool changes a level, the default level or the stop switch, and no MCP tool decides an approval. A message text or a file path can
 * appear in a pending item that the renderer shows; neither appears in a log row, an audit row, a log line or a notification.
 */

export const OfficialLineLevelSchema = z.enum(['hidden', 'read', 'confirm', 'auto']);
export type OfficialLineLevelDto = z.infer<typeof OfficialLineLevelSchema>;
/** One chat choice: a level of its own, or `default` (the chat has no row and uses the default level). */
export const OfficialLineLevelChoiceSchema = z.enum(['default', 'hidden', 'read', 'confirm', 'auto']);
export type OfficialLineLevelChoiceDto = z.infer<typeof OfficialLineLevelChoiceSchema>;

const ChatIdSchema = z.string().min(1).max(512);
const CodeSchema = z.string().regex(/^[A-Za-z0-9_:.-]{1,200}$/);

export const OFFICIAL_LINE_SEND_LOG_LIMIT = 50;
export const OFFICIAL_LINE_SEND_LOG_FILTERED_LIMIT = 200;

// ---- state ----

export const OfficialLineControlGetStateRequestSchema = z.strictObject({});
export const OfficialLineControlGetStateResultSchema = z.strictObject({
  /** False when this build has no official LINE module (the renderer hides the tab). */
  available: z.boolean(),
  /** Null when the module is not available. */
  defaultLevel: OfficialLineLevelSchema.nullable(),
  sendStopped: z.boolean(),
  /** A not paused Primary Admin account exists. */
  hasPrimaryAdmin: z.boolean(),
  /** The account gate of the dispatchers is true now (the same function). */
  accountVerified: z.boolean(),
});
export type OfficialLineControlStateDto = z.infer<typeof OfficialLineControlGetStateResultSchema>;

export const OfficialLineControlCheckEnvironmentRequestSchema = z.strictObject({});
/**
 * `supported` true: the environment check passed (structure checkpoints). `version` is the LINE version, `profileVersion` the version of the
 * setting in use, `measured` true when both are equal. Otherwise `code` is the real code (`environment_check_*`) and `cause` the code below it.
 */
export const OfficialLineControlCheckEnvironmentResultSchema = z.strictObject({
  supported: z.boolean(),
  version: z.string().max(64).nullable(),
  profileVersion: z.string().max(64).nullable(),
  measured: z.boolean().nullable(),
  code: CodeSchema.nullable(),
  cause: CodeSchema.nullable(),
});
export type OfficialLineEnvironmentStatusDto = z.infer<typeof OfficialLineControlCheckEnvironmentResultSchema>;

// ---- chats and levels ----

export const OfficialLineChatSchema = z.strictObject({
  chatType: ChatTypeSchema,
  chatId: ChatIdSchema,
  title: z.string().max(1024),
  /** The level that applies now (own level, else the default level). */
  level: OfficialLineLevelSchema,
  /** True when the chat has no level of its own. */
  levelIsDefault: z.boolean(),
  unreadCount: z.number().int().min(0),
  /** ISO time of the newest stored message; null when the chat has none. */
  latestMessageAt: z.string().nullable(),
  /** The Agent account is in this chat: all three tools refuse it. */
  isAgentChat: z.boolean(),
});
export type OfficialLineChatDto = z.infer<typeof OfficialLineChatSchema>;

export const OfficialLineControlListChatsRequestSchema = z.strictObject({});
export const OfficialLineControlListChatsResultSchema = z.strictObject({ chats: z.array(OfficialLineChatSchema) });

export const OfficialLineControlPreviewChatLevelRequestSchema = z.strictObject({ chatType: ChatTypeSchema, chatId: ChatIdSchema, level: OfficialLineLevelChoiceSchema });
export const OfficialLineChatLevelPreviewSchema = z.strictObject({
  chatType: ChatTypeSchema,
  chatId: ChatIdSchema,
  title: z.string().max(1024),
  from: OfficialLineLevelSchema,
  fromDefault: z.boolean(),
  to: OfficialLineLevelSchema,
  toDefault: z.boolean(),
});
export type OfficialLineChatLevelPreviewDto = z.infer<typeof OfficialLineChatLevelPreviewSchema>;
export const OfficialLineControlPreviewChatLevelResultSchema = z.strictObject({ preview: OfficialLineChatLevelPreviewSchema });

export const OfficialLineControlApplyChatLevelRequestSchema = z.strictObject({
  chatType: ChatTypeSchema,
  chatId: ChatIdSchema,
  from: OfficialLineLevelSchema,
  fromDefault: z.boolean(),
  to: OfficialLineLevelSchema,
  toDefault: z.boolean(),
});
export const OfficialLineControlApplyChatLevelResultSchema = z.strictObject({ chat: OfficialLineChatSchema });

export const OfficialLineControlPreviewDefaultLevelRequestSchema = z.strictObject({ level: OfficialLineLevelSchema });
export const OfficialLineDefaultLevelPreviewSchema = z.strictObject({
  from: OfficialLineLevelSchema,
  to: OfficialLineLevelSchema,
  /** The number of chats that have no level of their own and are not Agent chats. */
  affected: z.number().int().min(0),
});
export type OfficialLineDefaultLevelPreviewDto = z.infer<typeof OfficialLineDefaultLevelPreviewSchema>;
export const OfficialLineControlPreviewDefaultLevelResultSchema = z.strictObject({ preview: OfficialLineDefaultLevelPreviewSchema });

export const OfficialLineControlApplyDefaultLevelRequestSchema = z.strictObject({ from: OfficialLineLevelSchema, to: OfficialLineLevelSchema });
export const OfficialLineControlApplyDefaultLevelResultSchema = z.strictObject({ defaultLevel: OfficialLineLevelSchema });

export const OfficialLineControlSetSendStoppedRequestSchema = z.strictObject({ stopped: z.boolean() });
export const OfficialLineControlSetSendStoppedResultSchema = z.strictObject({ sendStopped: z.boolean() });

// ---- call (docs/architecture/official-line-call.md) ----

/** The id that the capture device setting holds when the user chooses the system default speaker (the value that LineMedia.exe accepts). */
export const OFFICIAL_LINE_SYSTEM_DEFAULT_CAPTURE_DEVICE = 'default';

const DeviceIdSchema = z.string().min(1).max(512).refine((value) => ![...value].some((char) => (char.codePointAt(0) ?? 0) < 0x20));

export const OfficialLineControlGetCallSettingsRequestSchema = z.strictObject({});
/** `enabled` is the stored value of `official_line_call_enabled`. */
export const OfficialLineControlGetCallSettingsResultSchema = z.strictObject({ enabled: z.boolean() });
export type OfficialLineCallSettingsDto = z.infer<typeof OfficialLineControlGetCallSettingsResultSchema>;

export const OfficialLineControlSetCallEnabledRequestSchema = z.strictObject({ enabled: z.boolean() });
/** The result holds the stored value after the write. */
export const OfficialLineControlSetCallEnabledResultSchema = z.strictObject({ enabled: z.boolean() });

export const OfficialLineCallAnswerItemSchema = z.strictObject({ chatType: ChatTypeSchema, chatId: ChatIdSchema, on: z.boolean() });
export const OfficialLineCallAnswerListSchema = z.strictObject({
  /** The default call answer. A chat with no item of its own uses it. */
  defaultOn: z.boolean(),
  /** The chats that have their own call answer. */
  items: z.array(OfficialLineCallAnswerItemSchema),
});
export type OfficialLineCallAnswerListDto = z.infer<typeof OfficialLineCallAnswerListSchema>;

export const OfficialLineControlListCallAnswersRequestSchema = z.strictObject({});
export const OfficialLineControlListCallAnswersResultSchema = OfficialLineCallAnswerListSchema;

/** `on` null: the chat uses the default call answer again. */
export const OfficialLineControlPreviewCallAnswerRequestSchema = z.strictObject({ chatType: ChatTypeSchema, chatId: ChatIdSchema, on: z.boolean().nullable() });
export const OfficialLineCallAnswerPreviewSchema = z.strictObject({
  chatType: ChatTypeSchema,
  chatId: ChatIdSchema,
  title: z.string().max(1024),
  from: z.boolean().nullable(),
  to: z.boolean().nullable(),
  defaultOn: z.boolean(),
});
export type OfficialLineCallAnswerPreviewDto = z.infer<typeof OfficialLineCallAnswerPreviewSchema>;
export const OfficialLineControlPreviewCallAnswerResultSchema = z.strictObject({ preview: OfficialLineCallAnswerPreviewSchema });

export const OfficialLineControlApplyCallAnswerRequestSchema = z.strictObject({
  chatType: ChatTypeSchema, chatId: ChatIdSchema, from: z.boolean().nullable(), to: z.boolean().nullable(),
});
export const OfficialLineControlApplyCallAnswerResultSchema = OfficialLineCallAnswerListSchema;

export const OfficialLineControlPreviewDefaultCallAnswerRequestSchema = z.strictObject({ on: z.boolean() });
export const OfficialLineDefaultCallAnswerPreviewSchema = z.strictObject({
  from: z.boolean(),
  to: z.boolean(),
  /** The number of chats of the account that have no call answer of their own. */
  affected: z.number().int().min(0),
});
export type OfficialLineDefaultCallAnswerPreviewDto = z.infer<typeof OfficialLineDefaultCallAnswerPreviewSchema>;
export const OfficialLineControlPreviewDefaultCallAnswerResultSchema = z.strictObject({ preview: OfficialLineDefaultCallAnswerPreviewSchema });

export const OfficialLineControlApplyDefaultCallAnswerRequestSchema = z.strictObject({ from: z.boolean(), to: z.boolean() });
export const OfficialLineControlApplyDefaultCallAnswerResultSchema = OfficialLineCallAnswerListSchema;

export const OfficialLineCaptureDeviceSchema = z.strictObject({ id: z.string().min(1).max(512), name: z.string().max(1024), isDefault: z.boolean() });
export const OfficialLineCaptureDeviceListSchema = z.strictObject({
  /** The stored device id; null when none is set. The device can be missing from `devices` (it is not in the system any more). */
  selected: z.string().nullable(),
  devices: z.array(OfficialLineCaptureDeviceSchema),
});
export type OfficialLineCaptureDeviceListDto = z.infer<typeof OfficialLineCaptureDeviceListSchema>;

export const OfficialLineControlListCaptureDevicesRequestSchema = z.strictObject({});
export const OfficialLineControlListCaptureDevicesResultSchema = OfficialLineCaptureDeviceListSchema;

export const OfficialLineControlApplyCaptureDeviceRequestSchema = z.strictObject({ from: DeviceIdSchema.nullable(), to: DeviceIdSchema });
export const OfficialLineControlApplyCaptureDeviceResultSchema = OfficialLineCaptureDeviceListSchema;

export const OfficialLineControlTestCaptureDeviceRequestSchema = z.strictObject({ id: DeviceIdSchema });
/** The peak (0 to 1) of a 3 second recording, or the real code of the media program. */
export const OfficialLineCaptureDeviceTestSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), peak: z.number().min(0).max(1) }),
  z.strictObject({ ok: z.literal(false), code: CodeSchema }),
]);
export type OfficialLineCaptureDeviceTestDto = z.infer<typeof OfficialLineCaptureDeviceTestSchema>;
export const OfficialLineControlTestCaptureDeviceResultSchema = z.strictObject({ test: OfficialLineCaptureDeviceTestSchema });

// ---- call voice service (docs/architecture/official-line-call-voice.md, 設定) ----

export const OFFICIAL_LINE_VOICE_ROUTES = ['off', 'openai', 'local'] as const;
export const OFFICIAL_LINE_VOICE_OPENAI_MODELS = ['gpt-realtime-2.1-mini', 'gpt-realtime-2.1'] as const;
export const OFFICIAL_LINE_VOICE_LOCAL_MODELS = ['small', 'medium', 'large-v3-turbo'] as const;
/** The computing of the local recognition: the GPU (NVIDIA CUDA) program or the CPU program. */
export const OFFICIAL_LINE_VOICE_WHISPER_BACKENDS = ['gpu', 'cpu'] as const;
/** The downloadable items: the CPU speech program, the three recognition models and the GPU (CUDA 12.4) speech program. */
export const OFFICIAL_LINE_VOICE_ITEMS = ['program', 'small', 'medium', 'large-v3-turbo', 'program-cuda'] as const;
export const OFFICIAL_LINE_VOICE_ANSWER_DELAY_MAX_MS = 30000;
/** The fixed text of the output test and of the listen test. */
export const OFFICIAL_LINE_VOICE_TEST_TEXT = '這是語音輸出測試。';
/** The model of the call Agent turns: `default` is `haiku`; the others are the Claude aliases of the shared list. */
export const OFFICIAL_LINE_VOICE_CALL_AGENT_MODELS = ['default', ...CLAUDE_MODEL_ALIASES] as const;
export const OFFICIAL_LINE_VOICE_SETTING_NAMES = ['route', 'answerDelayMs', 'outputDevice', 'openaiModel', 'localModel', 'ttsVoice', 'whisperBackend', 'callAgentModel'] as const;

export type OfficialLineVoiceItem = typeof OFFICIAL_LINE_VOICE_ITEMS[number];
export type OfficialLineVoiceSettingName = typeof OFFICIAL_LINE_VOICE_SETTING_NAMES[number];

export const OfficialLineVoiceSettingsSchema = z.strictObject({
  route: z.enum(OFFICIAL_LINE_VOICE_ROUTES),
  answerDelayMs: z.number().int().min(0).max(OFFICIAL_LINE_VOICE_ANSWER_DELAY_MAX_MS),
  /** The stored output device id; null when none is set. */
  outputDevice: z.string().max(512).nullable(),
  openaiModel: z.enum(OFFICIAL_LINE_VOICE_OPENAI_MODELS),
  localModel: z.enum(OFFICIAL_LINE_VOICE_LOCAL_MODELS),
  /** A voice name, or `default`. */
  ttsVoice: z.string().min(1).max(512),
  whisperBackend: z.enum(OFFICIAL_LINE_VOICE_WHISPER_BACKENDS),
  callAgentModel: z.enum(OFFICIAL_LINE_VOICE_CALL_AGENT_MODELS),
});
export type OfficialLineVoiceSettingsDto = z.infer<typeof OfficialLineVoiceSettingsSchema>;

/** One download item. `code` is set only with `failed` (a real code of the download, for example `voice_download_hash_mismatch`). */
export const OfficialLineVoiceDownloadSchema = z.strictObject({
  item: z.enum(OFFICIAL_LINE_VOICE_ITEMS),
  /** `checking`: the file has the right size and its SHA-256 check runs in the background. */
  status: z.enum(['absent', 'present', 'downloading', 'checking', 'failed']),
  code: CodeSchema.nullable(),
  receivedBytes: z.number().int().min(0),
  totalBytes: z.number().int().min(0),
});
export type OfficialLineVoiceDownloadDto = z.infer<typeof OfficialLineVoiceDownloadSchema>;
export const OfficialLineVoiceDownloadsSchema = z.strictObject({ downloads: z.array(OfficialLineVoiceDownloadSchema) });

export const OfficialLineVoiceNameSchema = z.strictObject({ name: z.string().min(1).max(256), culture: z.string().max(64) });

export const OfficialLineControlGetVoiceSettingsRequestSchema = z.strictObject({});
export const OfficialLineControlGetVoiceSettingsResultSchema = OfficialLineVoiceSettingsSchema.extend({
  /** Whether an OpenAI key is saved. The key is never returned. */
  hasKey: z.boolean(),
  downloads: z.array(OfficialLineVoiceDownloadSchema),
  /** The output devices (the capture device is not in the list); null when the media program gave no list. */
  devices: z.array(OfficialLineCaptureDeviceSchema).nullable(),
  /** True when the stored output device is the capture device now (the page shows a separate text). */
  outputIsCapture: z.boolean(),
  /** The synthesis voices; null when the media program gave no list. */
  voices: z.array(OfficialLineVoiceNameSchema).nullable(),
  /** The NVIDIA GPU check of this computer (nvidia-smi, no network): `driverOk` is true when the driver supports CUDA 12.4 (551.61 or newer on Windows). */
  gpu: z.strictObject({ nvidia: z.boolean(), driverOk: z.boolean(), name: z.string().max(128).nullable(), driver: z.string().max(32).nullable() }),
  /** The precondition code of the last check of the voice service that did not pass (an environment or settings state); null when none. */
  notReady: z.string().regex(/^[A-Za-z0-9_:.-]{1,200}$/).nullable(),
});
export type OfficialLineVoiceSettingsViewDto = z.infer<typeof OfficialLineControlGetVoiceSettingsResultSchema>;

/** One setting of the voice service. The service checks that the value fits the name. */
export const OfficialLineControlSetVoiceSettingRequestSchema = z.strictObject({
  name: z.enum(OFFICIAL_LINE_VOICE_SETTING_NAMES),
  value: z.union([z.string().min(1).max(512), z.number().int()]),
});
/** The stored settings after the write. */
export const OfficialLineControlSetVoiceSettingResultSchema = OfficialLineVoiceSettingsSchema;

/** The key is checked by the service (20 to 512 printable ASCII characters). The key is never in a result. */
export const OfficialLineControlSaveVoiceKeyRequestSchema = z.strictObject({ key: z.string().min(1).max(512) });
export const OfficialLineControlSaveVoiceKeyResultSchema = z.strictObject({ hasKey: z.boolean() });
export const OfficialLineControlClearVoiceKeyRequestSchema = z.strictObject({});
export const OfficialLineControlClearVoiceKeyResultSchema = z.strictObject({ hasKey: z.boolean() });

export const OfficialLineControlGetVoiceDownloadsRequestSchema = z.strictObject({});
export const OfficialLineControlGetVoiceDownloadsResultSchema = OfficialLineVoiceDownloadsSchema;
export const OfficialLineControlStartVoiceDownloadRequestSchema = z.strictObject({ item: z.enum(OFFICIAL_LINE_VOICE_ITEMS) });
export const OfficialLineControlStartVoiceDownloadResultSchema = OfficialLineVoiceDownloadsSchema;
export const OfficialLineControlCancelVoiceDownloadRequestSchema = z.strictObject({ item: z.enum(OFFICIAL_LINE_VOICE_ITEMS) });
export const OfficialLineControlCancelVoiceDownloadResultSchema = OfficialLineVoiceDownloadsSchema;
export const OfficialLineControlRemoveVoiceDownloadRequestSchema = z.strictObject({ item: z.enum(OFFICIAL_LINE_VOICE_ITEMS) });
export const OfficialLineControlRemoveVoiceDownloadResultSchema = OfficialLineVoiceDownloadsSchema;

/** The result of a voice output test: played, or the real code of the media program. */
export const OfficialLineVoicePlaySchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true) }),
  z.strictObject({ ok: z.literal(false), code: CodeSchema }),
]);
export type OfficialLineVoicePlayDto = z.infer<typeof OfficialLineVoicePlaySchema>;
/** Speaks the fixed test text with the selected voice to the selected output device. */
export const OfficialLineControlPlayVoiceTestRequestSchema = z.strictObject({});
export const OfficialLineControlPlayVoiceTestResultSchema = z.strictObject({ play: OfficialLineVoicePlaySchema });
/** Speaks the fixed test text with the selected voice to the system default playback device. */
export const OfficialLineControlListenVoiceRequestSchema = z.strictObject({});
export const OfficialLineControlListenVoiceResultSchema = z.strictObject({ play: OfficialLineVoicePlaySchema });

// ---- approvals ----

/** One item of a pending request as the card shows it. A file item has the full path (the user must see which file is sent). */
export const OfficialLinePendingItemSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('text'), text: z.string() }),
  z.strictObject({ kind: z.literal('file'), path: z.string().max(4096) }),
  z.strictObject({ kind: z.literal('delete'), senderName: z.string().nullable(), text: z.string() }),
  z.strictObject({ kind: z.literal('unknown') }),
]);
export type OfficialLinePendingItemDto = z.infer<typeof OfficialLinePendingItemSchema>;

export const OfficialLinePendingSchema = z.strictObject({
  pendingId: z.string().uuid(),
  chatType: ChatTypeSchema,
  chatId: ChatIdSchema,
  title: z.string().max(1024),
  action: z.enum(['send', 'delete']),
  items: z.array(OfficialLinePendingItemSchema),
  createdAt: z.number().int(),
  expiresAt: z.number().int(),
});
export type OfficialLinePendingDto = z.infer<typeof OfficialLinePendingSchema>;

export const OfficialLineControlListPendingRequestSchema = z.strictObject({});
export const OfficialLineControlListPendingResultSchema = z.strictObject({ pending: z.array(OfficialLinePendingSchema) });

export const OfficialLineControlDecidePendingRequestSchema = z.strictObject({ pendingId: z.string().uuid(), decision: z.enum(['approve', 'reject']) });
export const OfficialLineControlDecidePendingResultSchema = z.strictObject({ decided: z.literal(true) });

// ---- send log ----

export const OfficialLineSendLogFilterSchema = z.strictObject({
  /** Start of the range, inclusive (ISO time with offset). */
  from: z.iso.datetime({ offset: true }).optional(),
  /** End of the range, exclusive (the renderer sends the start of the day after the end date). */
  to: z.iso.datetime({ offset: true }).optional(),
  /** Part of the chat title; case is ignored. */
  chat: z.string().max(200).optional(),
});
export type OfficialLineSendLogFilterDto = z.infer<typeof OfficialLineSendLogFilterSchema>;

export const OfficialLineSendLogEntrySchema = z.strictObject({
  sendId: z.string().min(1),
  createdAt: z.string(),
  chatType: ChatTypeSchema,
  chatId: ChatIdSchema,
  title: z.string().max(1024),
  action: z.enum(['send', 'delete']),
  itemKind: z.enum(['text', 'image', 'file', 'delete']),
  status: z.enum(['sent', 'failed', 'unknown', 'denied', 'rejected', 'expired', 'skipped']),
  /** `code` or `code:lower_code`. */
  errorCode: z.string().nullable(),
  origin: z.enum(['internal_job', 'ui', 'external_client', 'acp_bot']),
  /** The id of the message that a delete removed. */
  targetMessageId: z.string().nullable(),
});
export type OfficialLineSendLogEntryDto = z.infer<typeof OfficialLineSendLogEntrySchema>;

export const OfficialLineControlListSendsRequestSchema = z.strictObject({ filter: OfficialLineSendLogFilterSchema.optional() });
export const OfficialLineControlListSendsResultSchema = z.strictObject({ sends: z.array(OfficialLineSendLogEntrySchema) });
