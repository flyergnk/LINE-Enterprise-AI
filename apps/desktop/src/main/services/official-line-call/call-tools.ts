// Port of createCallTools of LineBridge (F9 MCP tools): get_call_state, answer_call, decline_call, hang_up, set_camera, open_call_stream.
// - The service has no transport: the MCP handlers call `call(name, args, signal, caller)`. It imports no UIA, no database and no stream server.
//   The call state, the permission decision, the LINE actions and the stream token come from the injected deps.
// - A failure answers `{ error: { code } }`. The handler marks it as an error result. Every call writes one call log entry (codes only, no content).
// - A refused permission throws McpDomainError('PERMISSION_DENIED', code): the MCP layer answers it with the JSON-RPC error -32003.
//   Arguments that the input schema refuses throw McpDomainError('INVALID_INPUT', 'call_invalid_input').
// Port difference of the assembly: `current` and `authorize` can return a promise (the target reads the levels and the call answer from PostgreSQL).
// The order of the checks and the codes are the same.
// Port differences: the tool names have the prefix `official_line_`; the caller is `{ principalId }` (no LineBridge agent registration), so the log
// entry has `principalId` in place of `agentId` and the `get_call_state` result has no `agent` field.
import {
  OFFICIAL_LINE_ANSWER_CALL_TOOL_NAME, OFFICIAL_LINE_DECLINE_CALL_TOOL_NAME, OFFICIAL_LINE_GET_CALL_STATE_TOOL_NAME, OFFICIAL_LINE_HANG_UP_TOOL_NAME,
  OFFICIAL_LINE_OPEN_CALL_STREAM_TOOL_NAME, OFFICIAL_LINE_SET_CAMERA_TOOL_NAME, OfficialLineCallToolInputSchemas, type OfficialLineCallToolName,
} from '@line-agent/contracts';
import { McpDomainError } from '@line-agent/database';

export const CALL_TOOL_ERROR_CODES = ['call_invalid_input'] as const;

export type CallToolAction = 'answer' | 'decline' | 'hang_up' | 'set_camera' | 'open_stream';

/** The call state that a tool sees (the incoming call of a hidden chat is already `none`). */
export interface CallStateView {
  phase: 'none' | 'ringing' | 'active';
  callId: string | null;
  chatId: string | null;
  title: string | null;
  chatType: string | null;
  media: 'voice' | 'video' | null;
  camera: boolean | null;
}

/** The caller of a call tool: the principal that the MCP layer already authorized (see the note at CallToolsDeps). */
export interface CallToolCaller { principalId: string }

export interface CallLogEntry {
  action: 'get_state' | CallToolAction;
  state: CallStateView;
  result: string;
  /** The principal of the caller. */
  principalId: string;
}

export interface CallToolsDeps {
  /** The current call. `error` is a code when the LINE call state cannot be read. */
  current(): { state: CallStateView; error: string | null } | Promise<{ state: CallStateView; error: string | null }>;
  /**
   * The permission decision: null allows, any other value is the code of the refusal.
   * Every caller that reached a call tool is a caller that the MCP layer authorized (the desktop operator, the Primary Admin job, the token-less
   * local client, or an ACP bot whose token includes the tool). The implementation passes `agent: 'registered'` to decideCallAction for all of them.
   */
  authorize(action: CallToolAction, state: CallStateView, caller: CallToolCaller): string | null | Promise<string | null>;
  /** Acts in LINE (answer, decline, hang up, camera). */
  act(action: 'answer' | 'decline' | 'hang_up' | 'set_camera', options: { camera?: boolean }, signal: AbortSignal):
    Promise<{ ok: true } | { ok: false; code: string }>;
  /** The url and token of the stream; null when the stream server does not run. */
  openStream(callId: string, principalId: string): { url: string; token: string } | null;
  log(entry: CallLogEntry): void;
}

/** The service behind the six MCP call tools. */
export interface OfficialLineCallTools {
  call(name: OfficialLineCallToolName, args: Record<string, unknown>, signal: AbortSignal, caller: CallToolCaller): Promise<unknown>;
}

function parse<K extends OfficialLineCallToolName>(name: K, args: Record<string, unknown>): ReturnType<(typeof OfficialLineCallToolInputSchemas)[K]['parse']> {
  const parsed = OfficialLineCallToolInputSchemas[name].safeParse(args);
  if (!parsed.success) throw new McpDomainError('INVALID_INPUT', 'call_invalid_input');
  return parsed.data as ReturnType<(typeof OfficialLineCallToolInputSchemas)[K]['parse']>;
}

type Phases = readonly ('ringing' | 'active')[];

export function createCallTools(deps: CallToolsDeps): OfficialLineCallTools {
  /** The callId must be the current call, in a phase that the tool needs. Then the permission decision. */
  const guard = async (action: CallToolAction, callId: string, phases: Phases, caller: CallToolCaller):
    Promise<{ ok: true; state: CallStateView } | { ok: false; error: { code: string } }> => {
    const { state, error } = await deps.current();
    const fail = (code: string): { ok: false; error: { code: string } } => {
      deps.log({ action, state, result: code, principalId: caller.principalId });
      return { ok: false, error: { code } };
    };
    if (error) return fail(error);
    if (state.callId !== callId || state.phase === 'none') return fail('call_not_found');
    if (!phases.includes(state.phase)) return fail(phases.includes('ringing') ? 'call_not_ringing' : 'call_not_active');
    const denied = await deps.authorize(action, state, caller);
    if (denied) {
      deps.log({ action, state, result: denied, principalId: caller.principalId });
      throw new McpDomainError('PERMISSION_DENIED', denied);
    }
    return { ok: true, state };
  };

  const operate = async (action: 'answer' | 'decline' | 'hang_up' | 'set_camera', callId: string, phases: Phases,
    options: { camera?: boolean }, signal: AbortSignal, caller: CallToolCaller): Promise<unknown> => {
    const checked = await guard(action, callId, phases, caller);
    if (!checked.ok) return { error: checked.error };
    const result = await deps.act(action, options, signal);
    deps.log({ action, state: checked.state, result: result.ok ? 'ok' : result.code, principalId: caller.principalId });
    return result.ok ? { ok: true } : { error: { code: result.code } };
  };

  return {
    call: async (name, args, signal, caller) => {
      switch (name) {
        case OFFICIAL_LINE_GET_CALL_STATE_TOOL_NAME: {
          parse(name, args);
          const { state, error } = await deps.current();
          deps.log({ action: 'get_state', state, result: error ?? 'ok', principalId: caller.principalId });
          return error ? { error: { code: error } } : { ...state };
        }
        case OFFICIAL_LINE_ANSWER_CALL_TOOL_NAME: {
          const input = parse(name, args);
          return operate('answer', input.callId, ['ringing'], { camera: input.camera ?? false }, signal, caller);
        }
        case OFFICIAL_LINE_DECLINE_CALL_TOOL_NAME:
          return operate('decline', parse(name, args).callId, ['ringing'], {}, signal, caller);
        case OFFICIAL_LINE_HANG_UP_TOOL_NAME:
          return operate('hang_up', parse(name, args).callId, ['active'], {}, signal, caller);
        case OFFICIAL_LINE_SET_CAMERA_TOOL_NAME: {
          const input = parse(name, args);
          return operate('set_camera', input.callId, ['active'], { camera: input.on }, signal, caller);
        }
        case OFFICIAL_LINE_OPEN_CALL_STREAM_TOOL_NAME: {
          const input = parse(name, args);
          const checked = await guard('open_stream', input.callId, ['active'], caller);
          if (!checked.ok) return { error: checked.error };
          const opened = deps.openStream(input.callId, caller.principalId);
          deps.log({ action: 'open_stream', state: checked.state, result: opened ? 'ok' : 'stream_unavailable', principalId: caller.principalId });
          return opened ?? { error: { code: 'stream_unavailable' } };
        }
      }
    },
  };
}
