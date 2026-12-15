import { OFFICIAL_LINE_DELETE_MESSAGE_TOOL_NAME, OFFICIAL_LINE_FIND_CHAT_TOOL_NAME, OFFICIAL_LINE_SEND_TOOL_NAME, OfficialLineDeleteMessageInputSchema,
  OfficialLineFindChatInputSchema, OfficialLineSendInputSchema } from '@line-agent/contracts';
import { McpDomainError } from '@line-agent/database';
import type { McpServiceOptions } from '../options.js';
import { OFFICIAL_LINE_DELETE_INVALID_INPUT, OFFICIAL_LINE_FIND_INVALID_INPUT, OFFICIAL_LINE_SEND_INVALID_INPUT, deleteMessageOutput, findChatOutput, sendItemsOutput,
  sendOutputIsError } from '../tools/official-line-control.js';
import type { ExternalToolContext, ExternalToolHandler } from './types.js';

interface FindResources { control: NonNullable<McpServiceOptions['officialLineControl']> }

/** The origin of a call: `acp_bot` for an ACP bot token, `external_client` for the token-less local client. */
const externalOrigin = (ctx: ExternalToolContext): 'acp_bot' | 'external_client' => ctx.caller ? 'acp_bot' : 'external_client';
/** The principal of a call: `acp_bot:<bot id>` from the verified token, or `local-client:<requestId>`. */
const externalPrincipal = (ctx: ExternalToolContext): string => ctx.caller?.principalId ?? `local-client:${ctx.requestId}`;

/**
 * official_line_find_chat for the token-less local client (principal `local-client:<requestId>`) and for an ACP bot whose token includes the tool.
 * executeLocalClientRead authorizes and audits the call. The authorization transaction commits before run(), so the UIA work runs outside any transaction.
 */
export const externalOfficialLineFindHandler: ExternalToolHandler<FindResources, null> = {
  names: [OFFICIAL_LINE_FIND_CHAT_TOOL_NAME],
  prepare(deps) {
    const control = deps.options.officialLineControl;
    if (!control) throw new McpDomainError('SCOPE_DENIED', 'The official LINE control tools are unavailable.');
    return { control };
  },
  stageOptions: () => ({}),
  async stage() { return { data: null, resultCount: 1 }; },
  async run(_deps, ctx, { control }) {
    const parsed = OfficialLineFindChatInputSchema.safeParse(ctx.rawArgs);
    if (!parsed.success) return { kind: 'result', data: OFFICIAL_LINE_FIND_INVALID_INPUT, isError: true };
    ctx.releaseRequestSlot();
    const output = findChatOutput(await control.findChat({ ...parsed.data, origin: externalOrigin(ctx) }, ctx.signal));
    return { kind: 'result', data: output, isError: 'error' in output };
  },
};

/** official_line_send for the token-less local client; the same authorization and slot rules as the find handler. */
export const externalOfficialLineSendHandler: ExternalToolHandler<FindResources, null> = {
  names: [OFFICIAL_LINE_SEND_TOOL_NAME],
  prepare(deps) {
    const control = deps.options.officialLineControl;
    if (!control) throw new McpDomainError('SCOPE_DENIED', 'The official LINE control tools are unavailable.');
    return { control };
  },
  stageOptions: () => ({}),
  async stage() { return { data: null, resultCount: 1 }; },
  async run(_deps, ctx, { control }) {
    const parsed = OfficialLineSendInputSchema.safeParse(ctx.rawArgs);
    if (!parsed.success) return { kind: 'result', data: OFFICIAL_LINE_SEND_INVALID_INPUT, isError: true };
    // The call can wait up to 600 s for an approval: it must not hold a request slot.
    ctx.releaseRequestSlot();
    const output = sendItemsOutput(await control.sendItems({ ...parsed.data, origin: externalOrigin(ctx), principalId: externalPrincipal(ctx) }, ctx.signal));
    return { kind: 'result', data: output, isError: sendOutputIsError(output) };
  },
};

/** official_line_delete_message for the token-less local client; the same authorization and slot rules as the send handler. */
export const externalOfficialLineDeleteMessageHandler: ExternalToolHandler<FindResources, null> = {
  names: [OFFICIAL_LINE_DELETE_MESSAGE_TOOL_NAME],
  prepare(deps) {
    const control = deps.options.officialLineControl;
    if (!control) throw new McpDomainError('SCOPE_DENIED', 'The official LINE control tools are unavailable.');
    return { control };
  },
  stageOptions: () => ({}),
  async stage() { return { data: null, resultCount: 1 }; },
  async run(_deps, ctx, { control }) {
    const parsed = OfficialLineDeleteMessageInputSchema.safeParse(ctx.rawArgs);
    if (!parsed.success) return { kind: 'result', data: OFFICIAL_LINE_DELETE_INVALID_INPUT, isError: true };
    // The call can wait up to 600 s for an approval: it must not hold a request slot.
    ctx.releaseRequestSlot();
    const output = deleteMessageOutput(await control.deleteMessage({ ...parsed.data, origin: externalOrigin(ctx), principalId: externalPrincipal(ctx) }, ctx.signal));
    return { kind: 'result', data: output, isError: !output.ok };
  },
};
