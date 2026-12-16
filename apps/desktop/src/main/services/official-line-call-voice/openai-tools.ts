// MCP tools for the OpenAI Realtime route ("Function Calling bridge").
// Main is the MCP client of the internal MCP server and of the external HTTP MCP servers of the call job (`plan.extensions`).
// It lists their tools and runs each tool call on this computer.
// The internal MCP server decides all permissions from the call job, the same as for a text chat. This file filters no internal tool.
// Never write tool input, tool output, reply text, a header value or a token into a record, a log or an error message.
import { toolTraceInfo, type CallJobPlan, type CallJobProvider } from './call-agent.js';

/** The tool shape of the Realtime `session.update` (GA, session.type = 'realtime'). */
export interface RealtimeFunctionTool {
  type: 'function';
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/** The result of one tool call: the text for the model and the info of the `voice_agent_tool` record. */
export interface ToolRunResult {
  output: string;
  info: string;
}

/** The tools of one call, ready to use. */
export interface OpenAiToolkit {
  /** The MCP tools as Realtime tools. The session adds `hang_up`. */
  tools: RealtimeFunctionTool[];
  /** The MCP skill text of the call job (null when it is unavailable or the internal server failed). */
  skill: string | null;
  /** The identity block of the call job (null when it is unavailable). */
  identityBlock: string | null;
  /** True when a tool with this name came from an MCP server. */
  has(name: string): boolean;
  /** Runs one tool call. `rawArguments` is the JSON text of the model. It never rejects. */
  run(name: string, rawArguments: string): Promise<ToolRunResult>;
}

/** The tools of a call at one moment: the toolkit (null: hang_up only) and one record info for each source that is not available. */
export interface ToolsSnapshot {
  toolkit: OpenAiToolkit | null;
  /** The info of one `voice_agent_tools_unavailable` record each: a code (internal server) or `ext:<server>:<code>`. Codes only. */
  unavailable: string[];
}

/** What the route gets when it opens the tools of a call. Nothing here rejects. */
export interface OpenAiToolsHandle {
  /** Resolves when every source ended (list or failure). */
  ready: Promise<ToolsSnapshot>;
  /** The tools that are ready now. A source that is not ready is dropped with `list_timeout`. The result is fixed: a later result of a source is not used. */
  collect(): ToolsSnapshot;
  /** The call job (null: no job). It resolves when the job is open. The route ends it one time. */
  plan: Promise<CallJobPlan | null>;
  /** Stops the lists and the tool calls that run now. */
  abort(): void;
}

export const TOOL_LIST_TIMEOUT_MS = 10_000;
export const TOOL_CALL_TIMEOUT_MS = 60_000;
export const TOOL_OUTPUT_MAX_CHARS = 4000;
const REALTIME_KEY_PREFIX = 'openai';
const TOOL_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** Headers that the client sets itself (lower case). */
const CLIENT_HEADERS: ReadonlySet<string> = new Set(['accept', 'content-type', 'mcp-session-id', 'mcp-protocol-version']);

/**
 * The resident key of the call token for the OpenAI route. It has the call id, so a late end of the job of an old call
 * cannot release the token of a new call on the same chat. The MCP capability table treats the key as a plain text.
 */
export function openAiResidentKey(accountId: string, chatId: string, callId: string): string {
  return JSON.stringify([REALTIME_KEY_PREFIX, ['call', accountId, 'direct', chatId, callId], 0, REALTIME_KEY_PREFIX]);
}

type FetchResponse = { status: number; headers: { get(name: string): string | null }; text(): Promise<string> };
/** `redirect: 'error'`: a redirect never carries the credentials to another URL. It fails as `mcp_unreachable`. */
type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal; redirect: 'error' }) => Promise<FetchResponse>;

const cleanCode = (value: string): string => value.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 40) || 'tool_error';
const MESSAGE_MAX_CHARS = 300;
const cleanMessage = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim().slice(0, MESSAGE_MAX_CHARS) : undefined);

/**
 * `code` goes into a record. For an external server it is one of a fixed set (`http_<n>`, `mcp_unreachable`, `rpc_<integer>`, `tool_error`, ...),
 * never text that the server controls. `detail` (the message) and `serverCode` (the code of the server) go to the model only. They are never recorded or logged.
 */
class McpClientError extends Error {
  constructor(readonly code: string, readonly detail?: string, readonly serverCode?: string) { super(code); this.name = 'McpClientError'; }
}

type Reply = { id?: unknown; result?: unknown; error?: { code?: unknown; message?: unknown; data?: { code?: unknown } } };

/** The JSON-RPC message with this id from a `text/event-stream` body (the `data:` lines of each event are joined). */
function messageFromEventStream(body: string, id: number): Reply | null {
  for (const block of body.split(/\r?\n\r?\n/)) {
    const data = block.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).replace(/^ /, '')).join('\n');
    if (!data) continue;
    try {
      const message = JSON.parse(data) as Reply | null;
      if (message && typeof message === 'object' && message.id === id && ('result' in message || 'error' in message)) return message;
    } catch { /* not a JSON-RPC message */ }
  }
  return null;
}

/**
 * A small MCP client over HTTP (JSON-RPC 2.0, Streamable HTTP). `headers` carry the credentials (the bearer token of the internal server,
 * or the headers of an external server). The server can answer with JSON or with an event stream. A `Mcp-Session-Id` of the initialize
 * answer goes on every later request.
 */
class McpHttpClient {
  private nextId = 1;
  private sessionId: string | null = null;
  private protocolVersion: string | null = null;
  /** `external`: the codes of the errors come from a fixed set (the server controls the text of its errors). */
  constructor(private readonly endpoint: string, private readonly headers: Record<string, string>, private readonly fetchImpl: FetchLike,
    private readonly external = false) {}

  /** Sends one request or one notification. Gives the `result` of a request. Throws McpClientError with the real code. */
  async request(method: string, params: Record<string, unknown> | undefined, signal: AbortSignal, notification = false): Promise<Record<string, unknown>> {
    const id = notification ? null : this.nextId++;
    const body = JSON.stringify({ jsonrpc: '2.0', ...(id === null ? {} : { id }), method, ...(params ? { params } : {}) });
    let response: FetchResponse;
    try {
      response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: {
          ...this.headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
          ...(this.sessionId ? { 'Mcp-Session-Id': this.sessionId } : {}),
          ...(this.protocolVersion && method !== 'initialize' ? { 'MCP-Protocol-Version': this.protocolVersion } : {}),
        },
        body, signal, redirect: 'error',
      });
    } catch (error) {
      if (signal.aborted) throw error;
      throw new McpClientError('mcp_unreachable');
    }
    if (method === 'initialize') {
      const session = response.headers.get('mcp-session-id');
      if (session) this.sessionId = session;
    }
    // A read that fails because the signal aborted is a timeout or an abort, not an HTTP result.
    let text = '';
    try { text = await response.text(); } catch (error) { if (signal.aborted) throw error; }
    if (id === null) {
      if (response.status >= 400) throw new McpClientError(`http_${response.status}`);
      return {};
    }
    const stream = (response.headers.get('content-type') ?? '').toLowerCase().includes('text/event-stream');
    const parsed = stream ? messageFromEventStream(text, id) : ((): Reply | null => { try { return JSON.parse(text) as Reply | null; } catch { return null; } })();
    if (parsed && typeof parsed === 'object' && parsed.error) {
      const dataCode = parsed.error.data?.code;
      const rpcCode = parsed.error.code;
      if (this.external) {
        // The record code is `rpc_<integer>` or `tool_error`. The server code and the message go to the model only.
        throw new McpClientError(typeof rpcCode === 'number' && Number.isInteger(rpcCode) ? `rpc_${rpcCode}` : 'tool_error',
          cleanMessage(parsed.error.message), typeof dataCode === 'string' ? cleanCode(dataCode) : undefined);
      }
      throw new McpClientError(typeof dataCode === 'string' ? cleanCode(dataCode) : `rpc_${cleanCode(String(rpcCode ?? 'error'))}`, cleanMessage(parsed.error.message));
    }
    if (response.status >= 400 || !parsed || typeof parsed.result !== 'object' || parsed.result === null) throw new McpClientError(`http_${response.status}`);
    const result = parsed.result as Record<string, unknown>;
    if (method === 'initialize' && typeof result.protocolVersion === 'string') this.protocolVersion = result.protocolVersion.slice(0, 20);
    return result;
  }

  /** initialize, notifications/initialized and tools/list. */
  async listTools(signal: AbortSignal): Promise<Array<{ name?: unknown; description?: unknown; inputSchema?: unknown }>> {
    await this.request('initialize', {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'line-agent-call-voice', version: '1.0.0' },
    }, signal);
    await this.request('notifications/initialized', undefined, signal, true);
    const listed = await this.request('tools/list', undefined, signal);
    return Array.isArray(listed.tools) ? listed.tools as Array<{ name?: unknown; description?: unknown; inputSchema?: unknown }> : [];
  }
}

/**
 * The error code of a tool result that has `isError`, and its message (for the model only; the record has the code only).
 * An external server: the record code is always `tool_error`; the code of the server goes to the model as `serverCode`.
 */
function errorOf(result: Record<string, unknown>, external: boolean): { code: string; message?: string | undefined; serverCode?: string | undefined } {
  const raw = errorOfRaw(result);
  return external ? { code: 'tool_error', message: raw.message, ...(raw.code !== 'tool_error' ? { serverCode: raw.code } : {}) } : raw;
}

function errorOfRaw(result: Record<string, unknown>): { code: string; message?: string | undefined } {
  const pick = (value: unknown): { code: string; message?: string | undefined } | null => {
    if (!value || typeof value !== 'object') return null;
    const holder = value as { error?: unknown; message?: unknown };
    const error = holder.error;
    if (typeof error === 'string') return { code: cleanCode(error), message: cleanMessage(holder.message) };
    if (error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string') {
      return { code: cleanCode((error as { code: string }).code), message: cleanMessage((error as { message?: unknown }).message) ?? cleanMessage(holder.message) };
    }
    return null;
  };
  const structured = pick(result.structuredContent);
  if (structured) return structured;
  const content = Array.isArray(result.content) ? result.content as Array<{ type?: unknown; text?: unknown }> : [];
  for (const part of content) {
    if (part.type !== 'text' || typeof part.text !== 'string') continue;
    try { const found = pick(JSON.parse(part.text)); if (found) return found; } catch { /* not JSON */ }
  }
  return { code: 'tool_error' };
}

function textOf(result: Record<string, unknown>): string {
  const content = Array.isArray(result.content) ? result.content as Array<{ type?: unknown; text?: unknown }> : [];
  const parts = content.filter((part) => part.type === 'text' && typeof part.text === 'string').map((part) => part.text as string);
  if (parts.length > 0) return parts.join('\n');
  return result.structuredContent === undefined ? '' : JSON.stringify(result.structuredContent);
}

/** The output of a failed tool for the model. `outcome: unknown` tells that the effect of the tool is not known. */
type ErrorExtra = { message?: string | undefined; serverCode?: string | undefined; outcome?: 'unknown' };
const errorOutput = (code: string, extra?: ErrorExtra): string =>
  JSON.stringify({ error: code, ...(extra?.serverCode ? { server_code: extra.serverCode } : {}), ...(extra?.message ? { message: extra.message } : {}),
    ...(extra?.outcome ? { outcome: extra.outcome } : {}) });

export interface OpenToolsInput {
  job: CallJobProvider | undefined;
  identity: { accountId: string; chatId: string; callId: string } | null;
  /** Test hook. Default: the global `fetch`. */
  fetchImpl?: FetchLike;
  /** Test hook. Default 60 s. */
  callTimeoutMs?: number;
}

/** One MCP server of the call: the internal server (`name` null) or an external server. */
interface Source {
  name: string | null;
  client: McpHttpClient | null;
  /** True when the list ended (with tools or with a code). */
  done: boolean;
  /** The real code of a failure; null while it works. */
  code: string | null;
  items: Array<{ name?: unknown; description?: unknown; inputSchema?: unknown }>;
}

/** The info of a record for an external server: `ext:<server>:<code>`, characters of the stage record rule, at most 64. */
function externalInfo(server: string, code: string): string {
  return `ext:${server.slice(0, 24)}:${code.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 30)}`.slice(0, 64);
}

/** The code of a failed list. A timeout or an abort is `list_timeout`. */
function listCodeOf(error: unknown): string {
  if (error instanceof McpClientError) return error.code;
  const name = typeof error === 'object' && error !== null ? (error as { name?: string }).name ?? '' : '';
  return name === 'TimeoutError' || name === 'AbortError' ? 'list_timeout' : 'list_failed';
}

/**
 * Opens the call job, binds its token, and lists the MCP tools of the internal server and of the external HTTP servers of the job.
 * It never rejects. All servers list in parallel. No job provider or no identity: no job, hang_up only. A null plan: no tools, no record.
 * A failed open, bind or list gives a record info (the real code); the plan stays so that the route can end it.
 * A failed external server removes only its tools. Internal tools win over external tools when a name is the same.
 */
export function openOpenAiTools(input: OpenToolsInput): OpenAiToolsHandle {
  const controller = new AbortController();
  const fetchImpl: FetchLike = input.fetchImpl ?? ((url, init) => fetch(url, init));
  const callTimeoutMs = input.callTimeoutMs ?? TOOL_CALL_TIMEOUT_MS;
  type State = 'none' | 'opening' | 'open' | 'failed';
  let state: State = input.job && input.identity ? 'opening' : 'none';
  let openCode: string | null = null;
  let planValue: CallJobPlan | null = null;
  const sources: Source[] = [];
  let snapshot: ToolsSnapshot | null = null;
  let resolveReady!: (value: ToolsSnapshot) => void;
  const ready = new Promise<ToolsSnapshot>((resolve) => { resolveReady = resolve; });

  const build = (): ToolsSnapshot => {
    if (snapshot) return snapshot;
    const unavailable: string[] = [];
    if (state === 'none') return (snapshot = { toolkit: null, unavailable });
    if (state === 'failed') return (snapshot = { toolkit: null, unavailable: openCode ? [openCode] : [] });
    // The wait ended while the job was still opening: the lists never start for this call.
    if (state === 'opening') return (snapshot = { toolkit: null, unavailable: ['job_open_timeout'] });
    const tools: RealtimeFunctionTool[] = [];
    const entries = new Map<string, { client: McpHttpClient; tool: string; external: boolean }>();
    const taken = new Set<string>(['hang_up']);
    let anyWorks = false;
    let internalWorks = false;
    for (const source of sources) {
      const code = source.done ? source.code : 'list_timeout';
      if (code !== null || !source.client) {
        unavailable.push(source.name === null ? (code ?? 'list_failed').slice(0, 30) : externalInfo(source.name, code ?? 'list_failed'));
        continue;
      }
      anyWorks = true;
      if (source.name === null) internalWorks = true;
      let lost = false;
      for (const tool of source.items) {
        if (typeof tool.name !== 'string' || tool.name === '') continue;
        // An external tool is `<server>__<tool>`. A name that the Realtime API does not take, or a name that is taken, is dropped (one record for the source).
        const fullName = source.name === null ? tool.name : `${source.name.replace(/[^A-Za-z0-9_-]/g, '_')}__${tool.name}`;
        if (!TOOL_NAME_PATTERN.test(fullName) || taken.has(fullName)) { lost = true; continue; }
        taken.add(fullName);
        entries.set(fullName, { client: source.client, tool: tool.name, external: source.name !== null });
        tools.push({
          type: 'function', name: fullName, description: typeof tool.description === 'string' ? tool.description : '',
          parameters: tool.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema as Record<string, unknown> : { type: 'object', properties: {} },
        });
      }
      if (lost) unavailable.push(source.name === null ? 'bad_tool_name' : externalInfo(source.name, 'bad_tool_name'));
    }
    if (!anyWorks) return (snapshot = { toolkit: null, unavailable });
    const toolkit: OpenAiToolkit = {
      tools, skill: internalWorks ? planValue?.skill ?? null : null, identityBlock: planValue?.identityBlock ?? null, has: (name) => entries.has(name),
      run: async (name, rawArguments) => {
        const failed = (code: string, extra?: ErrorExtra): ToolRunResult =>
          ({ output: errorOutput(code, extra), info: toolTraceInfo({ toolName: name, ok: false, code }) });
        const entry = entries.get(name);
        if (!entry) return failed('unknown_tool');
        let args: Record<string, unknown>;
        try {
          const parsed: unknown = rawArguments.trim() === '' ? {} : JSON.parse(rawArguments);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return failed('invalid_arguments');
          args = parsed as Record<string, unknown>;
        } catch { return failed('invalid_arguments'); }
        const timeout = new AbortController();
        const timer = setTimeout(() => timeout.abort(), callTimeoutMs);
        try {
          const result = await entry.client.request('tools/call', { name: entry.tool, arguments: args }, AbortSignal.any([controller.signal, timeout.signal]));
          if (result.isError === true) { const found = errorOf(result, entry.external); return failed(found.code, { message: found.message, serverCode: found.serverCode }); }
          return { output: textOf(result).slice(0, TOOL_OUTPUT_MAX_CHARS), info: toolTraceInfo({ toolName: name, ok: true }) };
        } catch (error) {
          if (error instanceof McpClientError) return failed(error.code, { message: error.detail, serverCode: error.serverCode });
          // A timeout or an abort after the request left: the effect of the tool is not known.
          return failed(timeout.signal.aborted ? 'tool_timeout' : 'tool_aborted', { outcome: 'unknown' });
        } finally { clearTimeout(timer); }
      },
    };
    return (snapshot = { toolkit, unavailable });
  };

  const listSource = async (source: Source): Promise<void> => {
    try {
      source.items = await source.client!.listTools(AbortSignal.any([controller.signal, AbortSignal.timeout(TOOL_LIST_TIMEOUT_MS)]));
    } catch (error) { source.code = listCodeOf(error); }
    finally { source.done = true; }
  };

  const plan: Promise<CallJobPlan | null> = (async () => {
    if (!input.job || !input.identity) { resolveReady(build()); return null; }
    let opened: CallJobPlan | null;
    try { opened = await input.job.open(input.identity); }
    catch { state = 'failed'; openCode = 'voice_agent_job_failed'; resolveReady(build()); return null; }
    if (!opened) { state = 'none'; resolveReady(build()); return null; }
    planValue = opened;
    // The wait ended before the job was open: the snapshot is fixed. No bind and no list. The route ends the job.
    if (snapshot) { resolveReady(snapshot); return opened; }
    // https://modelcontextprotocol.io (JSON-RPC 2.0 over HTTP, `Authorization: Bearer <token>`), the same as the Claude CLI sends it.
    // The internal server: the token of the call job.
    const internal: Source = { name: null, client: null, done: false, code: null, items: [] };
    sources.push(internal);
    try {
      const bound = opened.bind(openAiResidentKey(input.identity.accountId, input.identity.chatId, input.identity.callId), true);
      if (bound === null) { internal.code = opened.bindCode() ?? 'bind_failed'; internal.done = true; }
      else if (bound === 'rebound') {
        // Another job holds the token: this job must not release it.
        try { opened.detach?.(); } catch { /* the job end still works */ }
        internal.code = 'bind_rebound'; internal.done = true;
      } else internal.client = new McpHttpClient(opened.mcpEndpoint, { Authorization: `Bearer ${bound.token}` }, fetchImpl);
    } catch { internal.code = 'bind_failed'; internal.done = true; }
    // The external servers that Claude loads for this job: HTTP servers for the provider `claude`. The headers hold the real values (an OAuth
    // server has its `Authorization` header from Main when the job is prepared). stdio servers are not bridged.
    for (const server of opened.extensions?.servers ?? []) {
      try {
        if (server.transport !== 'http' || !server.url || !server.providers.includes('claude')) continue;
        // The client sets these headers itself: a header of the server with the same name (any case) must not replace them.
        const headers: Record<string, string> = {};
        for (const [key, value] of Object.entries(server.headers)) if (!CLIENT_HEADERS.has(key.toLowerCase())) headers[key] = value;
        sources.push({ name: server.name, client: new McpHttpClient(server.url, headers, fetchImpl, true), done: false, code: null, items: [] });
      } catch {
        // A bad entry drops this server only.
        const name = typeof (server as { name?: unknown } | null)?.name === 'string' ? (server as { name: string }).name : 'unknown';
        sources.push({ name, client: null, done: true, code: 'ext_config_invalid', items: [] });
      }
    }
    state = 'open';
    await Promise.all(sources.filter((source) => source.client && !source.done).map(listSource));
    resolveReady(build());
    return opened;
  })().catch(() => { if (state !== 'open') state = 'failed'; resolveReady(build()); return planValue; });

  return { ready, collect: () => build(), plan, abort: () => controller.abort() };
}
