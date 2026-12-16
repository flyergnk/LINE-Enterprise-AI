// Interface of the official-line-control module (module-architecture: users import only this file; the assembly point creates the
// implementations and the stores). This file only re-exports. The find and send dispatchers (find/, send/) and the
// MCP tools use these components; connected-facade.ts assembles them.
export { OFFICIAL_LINE_CHAT_TYPES, OFFICIAL_LINE_LEVELS, OFFICIAL_LINE_ORIGINS, OFFICIAL_LINE_WRITE_ACTIONS, isOfficialLineChatType,
  isOfficialLineLevel } from './types.js';
export type { ChatTarget, OfficialLineChatType, OfficialLineLevel, OfficialLineOrigin, OfficialLineWriteAction } from './types.js';
// Permission decision and approval.
export { DEFAULT_PERMISSION_LEVEL, PERMISSION_ACTIONS, PERMISSION_ERROR_CODES, createSendRecheck, decidePermission, effectiveLevel,
  targetFromArguments } from './permissions/policy.js';
export type { PermissionAction, PermissionDecision, PermissionErrorCode, PermissionInput, PermissionPolicyConfig,
  PermissionStore } from './permissions/policy.js';
export { APPROVAL_ERROR_CODES, DEFAULT_APPROVAL_STORE_TIMEOUT_MS, DEFAULT_APPROVAL_TIMEOUT_MS, createApprovalBroker } from './permissions/approval-broker.js';
export type { ApprovalBroker, ApprovalConfig, ApprovalDecideResult, ApprovalDecisionState, ApprovalDeps, ApprovalErrorCode, ApprovalOutcome,
  ApprovalRequest, ApprovalStore, ApprovalStoreEntry, PendingSendDecided, PendingSendView } from './permissions/approval-broker.js';
// System components: rate limit, send queue, file check, send log.
export { DEFAULT_RATE_LIMIT, RATE_LIMIT_ERROR_CODES, SlidingWindowRateLimiter, admitSlidingWindow } from './system/rate-limit.js';
export type { RateLimitConfig, RateLimitErrorCode, RateLimiter, SlidingWindowResult } from './system/rate-limit.js';
export { DEFAULT_SEND_QUEUE_CONFIG, QUEUE_SEND_RESULTS, SEND_QUEUE_ERROR_CODES, createSendQueue, defaultDelay, intervalMs,
  waitBeforeNext } from './system/send-queue.js';
export type { QueueItemState, QueueSendResult, SendQueue, SendQueueConfig, SendQueueDeps, SendQueueErrorCode } from './system/send-queue.js';
export { DEFAULT_SEND_FILE_CHECK_CONFIG, SEND_BLOCKED_EXTENSIONS, SEND_FILE_CHECK_ERROR_CODES, SEND_FILE_MAX_BYTES, SEND_IMAGE_EXTENSIONS,
  SEND_IMAGE_MAX_BYTES, checkSendFile, decideSendFile, isInsideProtectedRoot, isLocalAbsolutePath } from './system/send-file-check.js';
export type { SendFileCheckConfig, SendFileCheckErrorCode, SendFileCheckResult } from './system/send-file-check.js';
export { SEND_LOG_ERROR_CODES, SEND_LOG_INVALID_LOWER_CODE, SEND_LOG_ITEM_KINDS, SEND_LOG_LOWER_CODE_PATTERN, SEND_LOG_MAX_LOWER_CODES,
  SEND_LOG_OUTER_CODE_PATTERN, SEND_LOG_STATUSES, approvalLogState, createSendLogger, formatErrorCode } from './system/send-log.js';
export type { SendLogErrorCode, SendLogInput, SendLogItemKind, SendLogRow, SendLogStatus, SendLogStore, SendLogWriteResult,
  SendLogger } from './system/send-log.js';
export { createSendExpectations, sendTextHash } from './system/send-expectations.js';
export type { SendExpectationHandle, SendExpectationInput, SendExpectationRow, SendExpectationStore, SendExpectations } from './system/send-expectations.js';
// Find flow (phase 3a): the dispatcher, the expectation builder and the UIA lock.
export { FIND_CHAT_ERROR_CODES, findChat } from './find/find-chat.js';
export type { FindChatConfig, FindChatDeps, FindChatErrorCode, FindChatRequest, FindChatResult, FindChatStore } from './find/find-chat.js';
export { buildChatContentExpectation } from './find/find-expectation.js';
export type { FindExpectationConfig, FindExpectationStore, FindStoredMessage } from './find/find-expectation.js';
// Front part shared by find and send, the mention component and the send flow (phase 3b).
export { TARGET_FRONT_ERROR_CODES, checkTargetFront } from './target/front-checks.js';
export type { TargetFrontDeps, TargetFrontErrorCode, TargetFrontRequest, TargetFrontResult, TargetFrontStore } from './target/front-checks.js';
export { OUTGOING_MENTIONS_MAX, mentionMidPattern, planMentions, resolveAgentMentions } from './mentions/mentions.js';
export type { MentionCandidate, MentionPlan, OutgoingMention } from './mentions/mentions.js';
export { SEND_STEP_CODES, sendMedia, sendText } from './send/send-steps.js';
export type { SendMediaPorts, SendStepCode, SendStepResult, SendTextPlan, SendTextPorts } from './send/send-steps.js';
export { SEND_ITEMS_ERROR_CODES, sendItems } from './send/send-items.js';
export type { SendItemInput, SendItemOutcome, SendItemsConfig, SendItemsDeps, SendItemsErrorCode, SendItemsRequest, SendItemsResult,
  SendItemsStore } from './send/send-items.js';
export { DELETE_LOOKUP_ERROR_CODES, lookupDeleteTarget } from './delete/delete-lookup.js';
export type { DeleteLookupConfig, DeleteLookupErrorCode, DeleteLookupResult, DeleteLookupStore, DeleteTargetInfo } from './delete/delete-lookup.js';
export { DELETE_MESSAGE_ERROR_CODES, deleteMessage, isChatTabInactive } from './delete/delete-message.js';
export type { DeleteMessageConfig, DeleteMessageDeps, DeleteMessageErrorCode, DeleteMessageRequest, DeleteMessageResult, DeleteMessageStore,
  DeleteOutcome } from './delete/delete-message.js';
export { UIA_LOCK_ERROR_CODES, createUiaLock } from './system/uia-lock.js';
export type { UiaLock, UiaLockErrorCode, UiaLockResult } from './system/uia-lock.js';
// Operation frame hooks of the send and delete dispatchers (phase 4).
export { runWithOperationFrame } from './system/operation-frame.js';
export type { OperationFrameHooks } from './system/operation-frame.js';
// Desktop settings page service (phase 4): levels, default level, stop switch, approvals, send log view.
export { OFFICIAL_LINE_UI_ERROR_CODES, createOfficialLineUiService } from './ui/ui-service.js';
export type { OfficialLineChatLevelPreview, OfficialLineEnvironmentStatus, OfficialLineUiDeps, OfficialLineUiErrorCode, OfficialLineUiPending,
  OfficialLineUiService, OfficialLineUiState, OfficialLineUiStore, UiResult } from './ui/ui-service.js';
export { countDefaultFollowers, filterTimeMs, pendingItemsView, settingChangeCode, toUiChat } from './ui/ui-model.js';
export type { PendingItemView, SettingChange, UiChatRow } from './ui/ui-model.js';
// Call voice service settings (the ports are given by the assembly point) and the output test player.
export type { OfficialLineUiVoiceDeps, VoiceUiSettings } from './ui/ui-voice.js';
export { playVoiceTest } from './ui/voice-test-player.js';
