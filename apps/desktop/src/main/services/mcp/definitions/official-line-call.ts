import {
  OFFICIAL_LINE_ANSWER_CALL_TOOL_NAME, OFFICIAL_LINE_DECLINE_CALL_TOOL_NAME, OFFICIAL_LINE_GET_CALL_STATE_TOOL_NAME, OFFICIAL_LINE_HANG_UP_TOOL_NAME,
  OFFICIAL_LINE_OPEN_CALL_STREAM_TOOL_NAME, OFFICIAL_LINE_SET_CAMERA_TOOL_NAME,
} from '@line-agent/contracts';

/**
 * The six official LINE call tools: port of the tools of LineBridge with the prefix `official_line_`. The tool text is all that an external agent has.
 * Answering, the stream and the camera need the "can answer" setting of the chat in the official LINE settings of LINE Agent Assistant.
 */
const callIdProperty = { type: 'string', minLength: 1, maxLength: 100, description: 'callId from official_line_get_call_state.' } as const;
const CALL_PERMISSION_NOTE = 'This needs the "can answer" setting of the chat in the official LINE settings of LINE Agent Assistant. '
  + 'A chat with the level `hidden` is never shown and gets no call action.';

export const OFFICIAL_LINE_GET_CALL_STATE_TOOL_DEFINITION = {
  name: OFFICIAL_LINE_GET_CALL_STATE_TOOL_NAME,
  description: 'Returns the current LINE call on this computer: `phase` is `none`, `ringing` (incoming) or `active`, with `callId`, `chatId`, `title`, `chatType`, `media` (`voice` or `video`) and `camera`. '
    + '`chatId` is null when the caller name matches no chat or several chats. Calls of hidden chats are not shown.',
  inputSchema: { type: 'object', additionalProperties: false, properties: {} },
} as const;

export const OFFICIAL_LINE_ANSWER_CALL_TOOL_DEFINITION = {
  name: OFFICIAL_LINE_ANSWER_CALL_TOOL_NAME,
  description: `Answers the ringing call with this \`callId\`. ${CALL_PERMISSION_NOTE}\`camera\` (default false) turns the camera on for a video call. LINE can come to the front for a moment.`,
  inputSchema: { type: 'object', additionalProperties: false, required: ['callId'],
    properties: { callId: callIdProperty, camera: { type: 'boolean', description: 'Turn the camera on when answering. Default false.' } } },
} as const;

export const OFFICIAL_LINE_DECLINE_CALL_TOOL_DEFINITION = {
  name: OFFICIAL_LINE_DECLINE_CALL_TOOL_NAME,
  description: 'Declines the ringing call with this `callId`.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['callId'], properties: { callId: callIdProperty } },
} as const;

export const OFFICIAL_LINE_HANG_UP_TOOL_DEFINITION = {
  name: OFFICIAL_LINE_HANG_UP_TOOL_NAME,
  description: 'Ends the active call with this `callId`.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['callId'], properties: { callId: callIdProperty } },
} as const;

export const OFFICIAL_LINE_SET_CAMERA_TOOL_DEFINITION = {
  name: OFFICIAL_LINE_SET_CAMERA_TOOL_NAME,
  description: `Turns the LINE camera on or off during the active call. ${CALL_PERMISSION_NOTE}Which camera LINE uses is set in LINE; LINE Agent Assistant does not send video into the call.`,
  inputSchema: { type: 'object', additionalProperties: false, required: ['callId', 'on'],
    properties: { callId: callIdProperty, on: { type: 'boolean' } } },
} as const;

export const OFFICIAL_LINE_OPEN_CALL_STREAM_TOOL_DEFINITION = {
  name: OFFICIAL_LINE_OPEN_CALL_STREAM_TOOL_NAME,
  description: 'Gives `url` and `token` of the local WebSocket that streams the audio (PCM16LE mono, 20 ms frames) and video (JPEG of the call window) of the active call to you. '
    + `${CALL_PERMISSION_NOTE}Send \`{"type":"hello","token":…,"audio":{"sampleRate":16000|24000},"video":{"fps":1-15}}\` as the first text frame. `
    + 'The stream goes one way only: LINE Agent Assistant does not play your audio or video into the call.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['callId'], properties: { callId: callIdProperty } },
} as const;

/** The six definitions in the order of the tool names. */
export const OFFICIAL_LINE_CALL_TOOL_DEFINITIONS = [
  OFFICIAL_LINE_GET_CALL_STATE_TOOL_DEFINITION, OFFICIAL_LINE_ANSWER_CALL_TOOL_DEFINITION, OFFICIAL_LINE_DECLINE_CALL_TOOL_DEFINITION,
  OFFICIAL_LINE_HANG_UP_TOOL_DEFINITION, OFFICIAL_LINE_SET_CAMERA_TOOL_DEFINITION, OFFICIAL_LINE_OPEN_CALL_STREAM_TOOL_DEFINITION,
] as const;
