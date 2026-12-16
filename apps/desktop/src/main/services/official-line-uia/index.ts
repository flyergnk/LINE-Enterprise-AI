// uia 模組對外的介面（module-architecture〈模組與介面〉：使用的一方只 import 這個檔案；實作由組裝點建立）。
// F3〈元件拆分〉：元件分定位（locate/）、動作（act/）、檢查（check/）三層；層與層、元件與元件不互相 import，只共用 uia-client，不碰 db。
// chat-content.ts 是「找聊天室窗」元件的純函式（同名聊天室用訊息內容確認），只由同一個元件的 chat-window.ts 使用。
export { createUiaClient, parseUiaResponseLine, UIA_CLIENT_ERROR_CODES } from './uia-client.js';
export type { InputGate, UiaClient, UiaClientConfig, UiaClientErrorCode, UiaResponse } from './uia-client.js';
export { verifyLineUiaResources } from './resources.js';
export type { LineUiaResources } from './resources.js';
// 定位層
export { CHAT_WINDOW_ERROR_CODES, createChatWindowFinder, currentFilterEligible, decideCandidates, parseCandidates, publicCandidates } from './locate/chat-window.js';
export type { CandidateDecision, ChatWindowCandidate, ChatWindowConfig, ChatWindowErrorCode, ChatWindowFinder,
  ChatWindowResult, ChatWindowRoute, ChatWindowRouteDetail, ParsedCandidate } from './locate/chat-window.js';
export { collectPlainTexts, decideByContent, deleteNeighborNames, expectedMessageNames, expectedReplyNames, listedMessageNames,formatDateLabel, formatTimeLabel, messageSearchQuery, parsePreview,
  previewExpectation, recentTextMessages, verifyMessages } from './locate/chat-content.js';
export type { ChatContentExpectation, ChatContentFormat, ContentDecision, ExpectedMessage, ExpectedReply, ListedMessage,ParsedPreview, PreviewExpectation, SameNameChat,
  StoredMessage } from './locate/chat-content.js';
export { createLineWindowReader, parseLineWindows } from './locate/line-windows.js';
export type { LineWindowReader, LineWindowRect } from './locate/line-windows.js';
// 動作層：文字輸入＋送出動作（T5.3）、送圖片（剪貼簿）、送檔案（選檔視窗）（T6.3）。
export { createSendAction, enterMayHaveSent, fillTextCode, pressEnterCode, restoreResultOf, SEND_ACTION_ERROR_CODES } from './act/send-action.js';
export type { FillTextResult, MessageListSnapshot, PressEnterResult, RestoreForegroundResult, SendAction, SendActionConfig,
  SendActionErrorCode, TextMention } from './act/send-action.js';
export { CLIPBOARD_ERROR_CODES, createImagePaster, pasteImageCode } from './act/clipboard.js';
export type { ClipboardErrorCode, ImagePaster, ImagePasteConfig, PasteImageResult } from './act/clipboard.js';
export { createFileDialogSender, FILE_DIALOG_ERROR_CODES, fileMayHaveSent, sendFileCode } from './act/file-dialog.js';
// F3〈刪除訊息〉：社群訊息從所有成員端刪除。
export { createDeleteAction, DELETE_ACTION_ERROR_CODES, deleteActionCode, deleteSearchQuery } from './act/delete-action.js';
export type { DeleteAction, DeleteActionConfig, DeleteActionErrorCode, DeleteActionResult, DeleteNeighbors } from './act/delete-action.js';
// F9〈LINE 通話視窗〉：call_state、call_action 在 UIA 模組內的元件。
export { callActionCode, createCallControl, parseCallState } from './act/call-control.js';
export type { CallControl, CallControlAction, CallControlErrorCode, ObservedCallState } from './act/call-control.js';
export type { FileDialogConfig, FileDialogErrorCode, FileDialogSender, SendFileResult } from './act/file-dialog.js';
// 檢查層：環境檢查、狀態檢查、結果檢查（T5.3），由系統組合。
export { createEnvironmentChecker, ENVIRONMENT_CHECK_ERROR_CODES, environmentCheckCode, parseCheckpoints } from './check/environment.js';
export type { EnvironmentCheckErrorCode, EnvironmentCheckpoint, EnvironmentChecker, EnvironmentCheckResult } from './check/environment.js';
export { createMainWindowRestoringChecker } from './check/main-window.js';
export { createStateChecker, STATE_CHECK_ERROR_CODES, stateCheckCode } from './check/state-check.js';
export type { StateChecker, StateCheckErrorCode, StateCheckResult } from './check/state-check.js';
export { createResultChecker, RESULT_CHECK_ERROR_CODES, SEND_RESULTS } from './check/result-check.js';
export type { MediaResultCheckConfig, MediaResultCheckResult, ResultChecker, ResultCheckConfig, ResultCheckErrorCode, ResultCheckResult,
  SendResult } from './check/result-check.js';
