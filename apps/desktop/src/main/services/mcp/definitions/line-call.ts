import {
  LINE_CALL_ANSWER_TOOL_NAME, LINE_CALL_GET_STATE_TOOL_NAME, LINE_CALL_HANG_UP_TOOL_NAME, LINE_CALL_OPEN_STREAM_TOOL_NAME,
} from '@line-agent/contracts';

/**
 * The four call tools of the Agent account (docs/architecture/agent-line-call.md). The Agent account answers a 1:1 audio call itself.
 * The tool text is all that an external agent has.
 */
const callIdProperty = { type: 'string', minLength: 1, maxLength: 100, description: 'callId from line_call_get_state.' } as const;
const CALL_PERMISSION_NOTE = 'This needs the "can answer" setting of the caller chat of the Agent account (or its default), and a logged in Agent account.';

export const LINE_CALL_GET_STATE_TOOL_DEFINITION = {
  name: LINE_CALL_GET_STATE_TOOL_NAME,
  description: 'Returns the current 1:1 audio call of the Agent account: `phase` is `none`, `ringing` (incoming) or `active`, with `callId` and `chatId` (the MID of the caller). '
    + 'An incoming call that nobody answers within 60 s is dropped.',
  inputSchema: { type: 'object', additionalProperties: false, properties: {} },
} as const;

export const LINE_CALL_ANSWER_TOOL_DEFINITION = {
  name: LINE_CALL_ANSWER_TOOL_NAME,
  description: `Answers the ringing call of the Agent account with this \`callId\`. ${CALL_PERMISSION_NOTE}`,
  inputSchema: { type: 'object', additionalProperties: false, required: ['callId'], properties: { callId: callIdProperty } },
} as const;

export const LINE_CALL_HANG_UP_TOOL_DEFINITION = {
  name: LINE_CALL_HANG_UP_TOOL_NAME,
  description: 'Ends the active call of the Agent account with this `callId`.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['callId'], properties: { callId: callIdProperty } },
} as const;

export const LINE_CALL_OPEN_STREAM_TOOL_DEFINITION = {
  name: LINE_CALL_OPEN_STREAM_TOOL_NAME,
  description: 'Gives `url` and `token` of the local WebSocket for the audio of the active call of the Agent account. '
    + `${CALL_PERMISSION_NOTE} Send \`{"type":"hello","token":…,"audio":{"sampleRate":16000|24000}}\` as the first text frame. `
    + 'You receive the audio of the caller as binary frames (byte 0x01, then PCM16LE mono, 20 ms). '
    + 'You can send audio into the call as binary frames of the same shape: byte 0x01, then PCM16LE mono at the hello sample rate.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['callId'], properties: { callId: callIdProperty } },
} as const;

/** The four definitions in the order of the tool names. */
export const LINE_CALL_TOOL_DEFINITIONS = [
  LINE_CALL_GET_STATE_TOOL_DEFINITION, LINE_CALL_ANSWER_TOOL_DEFINITION, LINE_CALL_HANG_UP_TOOL_DEFINITION, LINE_CALL_OPEN_STREAM_TOOL_DEFINITION,
] as const;
