import {
  OFFICIAL_LINE_DELETE_MESSAGE_TOOL_NAME, OFFICIAL_LINE_FIND_CHAT_TOOL_NAME, OFFICIAL_LINE_SEND_TOOL_NAME, OfficialLineDeleteMessageInputSchema,
  OfficialLineFindChatInputSchema, OfficialLineSendInputSchema,
  type OfficialLineDeleteMessageOutput, type OfficialLineFindChatOutput, type OfficialLineSendOutput,
} from '@line-agent/contracts';
import { McpDomainError } from '@line-agent/database';
import type { DeleteMessageResult, FindChatResult, SendItemsResult } from '../../official-line-control/index.js';
import type { McpServiceOptions } from '../options.js';
import type { InternalStagedToolHandler } from './types.js';

/** Error codes that the tool handlers of official_line_find_chat make themselves (the module codes are in the module lists). */
export const OFFICIAL_LINE_FIND_TOOL_ERROR_CODES = ['official_line_invalid_input'] as const;
// official_line_send makes the same code (OFFICIAL_LINE_SEND_INVALID_INPUT below).
export type OfficialLineFindToolErrorCode = typeof OFFICIAL_LINE_FIND_TOOL_ERROR_CODES[number];

/** The tool output for arguments that the input schema refuses. */
export const OFFICIAL_LINE_FIND_INVALID_INPUT: OfficialLineFindChatOutput = { error: { code: 'official_line_invalid_input' } };

/** The tool result of one find call: the opened chat, or the error with the real code of the failing step. */
export function findChatOutput(result: FindChatResult): OfficialLineFindChatOutput {
  if (!result.ok) {
    return { error: { code: result.code, ...(result.cause === undefined ? {} : { cause: result.cause }),
      ...(result.lineVersion === undefined ? {} : { lineVersion: result.lineVersion }) } };
  }
  const { ok: _ok, ...opened } = result;
  return opened;
}

/** The JSON-RPC result of one find output. */
export function findChatRespond(output: unknown): Record<string, unknown> {
  const value = output as OfficialLineFindChatOutput;
  return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value as unknown as Record<string, unknown>, isError: 'error' in value };
}

interface FindResources { control: NonNullable<McpServiceOptions['officialLineControl']> }

/**
 * official_line_find_chat. Staged like send_to_target: the principal is re-resolved and audited inside the short authorization transaction
 * (the desktop operator and the Primary Admin only; anything else gets SCOPE_DENIED and an AUTH_REJECTED audit row). That transaction is
 * the only part that holds a request slot. The arguments are parsed after it, so a caller without permission always gets SCOPE_DENIED.
 * The UIA work runs after the commit (no transaction, no request slot). The module does the rate limit, the checks and the permission decision.
 */
export const officialLineFindChatHandler: InternalStagedToolHandler<FindResources, { principalId: string }> = {
  kind: 'staged',
  names: [OFFICIAL_LINE_FIND_CHAT_TOOL_NAME],
  finalCheck: () => false,
  prepare(deps) {
    const control = deps.options.officialLineControl;
    if (!control) throw new McpDomainError('SCOPE_DENIED', 'The official LINE control tools are unavailable.');
    return { ok: true, resources: { control } };
  },
  stageInput: () => ({ toolName: OFFICIAL_LINE_FIND_CHAT_TOOL_NAME }),
  async stage(_deps, _call, _resources, tx) { return { data: { principalId: tx.principalId }, resultCount: 1 }; },
  async run(_deps, call, { control }, staged) {
    const parsed = OfficialLineFindChatInputSchema.safeParse(call.rawArgs);
    if (!parsed.success) return OFFICIAL_LINE_FIND_INVALID_INPUT;
    return findChatOutput(await control.findChat({ ...parsed.data, origin: staged.principalId === 'internal:ui' ? 'ui' : 'internal_job' }, call.signal));
  },
  respond: (_name, output) => findChatRespond(output),
};

/** The tool output for send arguments that the input schema refuses. */
export const OFFICIAL_LINE_SEND_INVALID_INPUT: OfficialLineSendOutput = { error: { code: 'official_line_invalid_input' } };

/** The tool result of one send call: one result for each item, or the error with the real code of the failing step (and the results when the log failed). */
export function sendItemsOutput(result: SendItemsResult): OfficialLineSendOutput {
  if (result.ok) return { results: result.results };
  return { error: { code: result.code, ...(result.cause === undefined ? {} : { cause: result.cause }), ...(result.results === undefined ? {} : { results: result.results }) } };
}

/** True when the call needs the attention of the caller: an error, or an item that is not `sent`. */
export function sendOutputIsError(output: OfficialLineSendOutput): boolean {
  return 'error' in output || output.results.some((entry) => entry.state !== 'sent');
}

/** The JSON-RPC result of one send output. */
export function sendItemsRespond(output: unknown): Record<string, unknown> {
  const value = output as OfficialLineSendOutput;
  return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value as unknown as Record<string, unknown>, isError: sendOutputIsError(value) };
}

/**
 * official_line_send. Same staging as the find tool: the principal is re-resolved and audited in the short authorization transaction
 * (the desktop operator and the Primary Admin only), the arguments are parsed after it, and the UIA work runs after the commit.
 * finalCheck is false: the messages are already sent when the output exists, so the result must reach the caller (a hidden result would invite a second send).
 */
export const officialLineSendHandler: InternalStagedToolHandler<FindResources, { principalId: string }> = {
  kind: 'staged',
  names: [OFFICIAL_LINE_SEND_TOOL_NAME],
  finalCheck: () => false,
  prepare(deps) {
    const control = deps.options.officialLineControl;
    if (!control) throw new McpDomainError('SCOPE_DENIED', 'The official LINE control tools are unavailable.');
    return { ok: true, resources: { control } };
  },
  stageInput: () => ({ toolName: OFFICIAL_LINE_SEND_TOOL_NAME }),
  async stage(_deps, _call, _resources, tx) { return { data: { principalId: tx.principalId }, resultCount: 1 }; },
  async run(_deps, call, { control }, staged) {
    const parsed = OfficialLineSendInputSchema.safeParse(call.rawArgs);
    if (!parsed.success) return OFFICIAL_LINE_SEND_INVALID_INPUT;
    return sendItemsOutput(await control.sendItems({ ...parsed.data, origin: staged.principalId === 'internal:ui' ? 'ui' : 'internal_job',
      principalId: staged.principalId, jobId: call.context.jobId }, call.signal));
  },
  respond: (_name, output) => sendItemsRespond(output),
};

/** The tool output for delete arguments that the input schema refuses. */
export const OFFICIAL_LINE_DELETE_INVALID_INPUT: OfficialLineDeleteMessageOutput = { ok: false, code: 'official_line_invalid_input' };

/** The tool result of one delete call: `deleted`, or the failure with the real code of the failing step. The message text is never in it. */
export function deleteMessageOutput(result: DeleteMessageResult): OfficialLineDeleteMessageOutput {
  if (result.ok) return { ok: true, result: 'deleted' };
  return { ok: false, ...(result.state === undefined ? {} : { state: result.state }), code: result.code,
    ...(result.cause === undefined ? {} : { cause: result.cause }), ...(result.result === undefined ? {} : { result: result.result }) };
}

/** The JSON-RPC result of one delete output. */
export function deleteMessageRespond(output: unknown): Record<string, unknown> {
  const value = output as OfficialLineDeleteMessageOutput;
  return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value as unknown as Record<string, unknown>, isError: !value.ok };
}

/**
 * official_line_delete_message. Same staging as the send tool: the principal is re-resolved and audited in the short authorization transaction
 * (the desktop operator and the Primary Admin only), the arguments are parsed after it, and the UIA work runs after the commit.
 * finalCheck is false: the message may be deleted when the output exists, so the result must reach the caller (a hidden result would invite a second call).
 */
export const officialLineDeleteMessageHandler: InternalStagedToolHandler<FindResources, { principalId: string }> = {
  kind: 'staged',
  names: [OFFICIAL_LINE_DELETE_MESSAGE_TOOL_NAME],
  finalCheck: () => false,
  prepare(deps) {
    const control = deps.options.officialLineControl;
    if (!control) throw new McpDomainError('SCOPE_DENIED', 'The official LINE control tools are unavailable.');
    return { ok: true, resources: { control } };
  },
  stageInput: () => ({ toolName: OFFICIAL_LINE_DELETE_MESSAGE_TOOL_NAME }),
  async stage(_deps, _call, _resources, tx) { return { data: { principalId: tx.principalId }, resultCount: 1 }; },
  async run(_deps, call, { control }, staged) {
    const parsed = OfficialLineDeleteMessageInputSchema.safeParse(call.rawArgs);
    if (!parsed.success) return OFFICIAL_LINE_DELETE_INVALID_INPUT;
    return deleteMessageOutput(await control.deleteMessage({ ...parsed.data, origin: staged.principalId === 'internal:ui' ? 'ui' : 'internal_job',
      principalId: staged.principalId }, call.signal));
  },
  respond: (_name, output) => deleteMessageRespond(output),
};
