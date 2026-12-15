import { McpDomainError, isLockTimeoutError } from '@line-agent/database';
import { DIAGNOSTIC_DETAIL_PATTERN, diagnosticFailure, type DiagnosticIdentity, type SafeDiagnostic } from '@line-agent/contracts';

const SUPPORTED_MCP_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;
export function negotiateMcpProtocol(requested: unknown): string {
  return typeof requested === 'string' && (SUPPORTED_MCP_PROTOCOLS as readonly string[]).includes(requested)
    ? requested
    : SUPPORTED_MCP_PROTOCOLS[0];
}

export type JsonRpcId = string | number | null;
export type JsonRpcHttpResponse = { httpStatus: number; body: Record<string, unknown> };

export type JsonRpcEnvelope =
  | { ok: true; id: JsonRpcId; method: string; params: unknown }
  | { ok: false; response: JsonRpcHttpResponse };

/** Checks the JSON-RPC 2.0 envelope. Failure responses are the HTTP 400 answers of the endpoints. */
export function parseJsonRpcEnvelope(rawPayload: unknown): JsonRpcEnvelope {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return {
      ok: false,
      response: {
        httpStatus: 400,
        body: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request.' } },
      },
    };
  }
  const rpc = rawPayload as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
  const id: JsonRpcId = typeof rpc.id === 'string' || typeof rpc.id === 'number' || rpc.id === null ? rpc.id : null;
  if (rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string') {
    return {
      ok: false,
      response: {
        httpStatus: 400,
        body: { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid JSON-RPC 2.0 envelope.' } },
      },
    };
  }
  return { ok: true, id, method: rpc.method, params: rpc.params };
}

/** Stable JSON-RPC code of the busy result (a lock timeout of the database). -32001 is the token result, so the busy result has its own code. */
export const MCP_BUSY_JSONRPC_CODE = -32010;
/** A lock timeout after a tool body with a possible effect started. Not retryable; the outcome is unknown. */
export const MCP_LOCK_TIMEOUT_AFTER_EFFECT_JSONRPC_CODE = -32011;

/** What the call was: `tools.call.<tool name>` or the method with `/` turned into `.`. Only letters, digits, `_` and `.`; at most 64 characters. */
export function mcpCallLabel(method: string, params: unknown): string {
  const name = method === 'tools/call' && params && typeof params === 'object' ? (params as { name?: unknown }).name : undefined;
  const raw = typeof name === 'string' && /^[A-Za-z0-9_]{1,48}$/.test(name) ? `tools.call.${name}` : method.replace(/[^A-Za-z0-9_]/g, '.');
  return raw.slice(0, 64) || 'unknown';
}

/**
 * True for the typed cancel error, and for an AbortError only when the request signal is aborted (fetch, pg, throwIfAborted).
 * An AbortError while the request signal is not aborted is a real failure.
 */
export function isMcpCancelled(error: unknown, requestAborted = false): boolean {
  if (error instanceof McpDomainError) return error.code === 'MCP_REQUEST_CANCELLED';
  return requestAborted && typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError';
}

export interface McpErrorContext {
  /** True when the signal of the request is aborted. It decides whether an AbortError is a cancel. */
  requestAborted?: boolean;
  /** The label of the call (see mcpCallLabel). It joins the detail of an unexpected error and the busy record. */
  label?: string;
  /** Called for a busy result. It is an expected result, so it writes no failure. */
  onBusy?: (label: string, identity?: DiagnosticIdentity) => void;
  /** Called for a cancel that came after a tool body with a possible effect started (the outcome is unknown). */
  onCancelledAfterEffect?: (label: string, identity?: DiagnosticIdentity) => void;
}

export function mapErrorToJsonRpc(
  id: JsonRpcId,
  error: unknown,
  onDiagnostic: ((diagnostic: SafeDiagnostic, identity?: DiagnosticIdentity) => void) | undefined,
  identity?: DiagnosticIdentity,
  context: McpErrorContext = {},
): JsonRpcHttpResponse {
  // The retryable busy result is only the one that withMcpTransaction throws when no effect can have happened.
  // Any other lock timeout (after a tool body with an effect started, or outside withMcpTransaction) is not retryable: see below.
  if (error instanceof McpDomainError && error.code === 'MCP_BUSY_LOCK_TIMEOUT') {
    try { context.onBusy?.(context.label ?? 'unknown', identity); }
    catch { /* Observation cannot affect the response. */ }
    return {
      httpStatus: 503,
      body: {
        jsonrpc: '2.0',
        id,
        error: {
          code: MCP_BUSY_JSONRPC_CODE,
          message: 'The database is busy; retry the request shortly.',
          data: { code: 'MCP_BUSY_LOCK_TIMEOUT', retryable: true },
        },
      },
    };
  }
  // An aborted request (client disconnect, shutdown) is expected: no failed row, no diagnostic. The client is gone, so the body is a formality.
  if (isMcpCancelled(error, context.requestAborted === true)) {
    // A cancel after a tool body with a possible effect started has an unknown outcome: one observed row. A cancel before the body is silent.
    if (error instanceof McpDomainError && error.afterEffect) {
      try { context.onCancelledAfterEffect?.(context.label ?? 'unknown', identity); }
      catch { /* Observation cannot affect the response. */ }
    }
    return {
      httpStatus: 499,
      body: { jsonrpc: '2.0', id, error: { code: -32800, message: 'Request cancelled.', data: { code: 'MCP_REQUEST_CANCELLED' } } },
    };
  }
  // The request deadline passed (HTTP deadline or database deadline): a failed row with the real code and the timeout category.
  if (error instanceof McpDomainError && error.code === 'MCP_REQUEST_TIMEOUT') {
    // After a tool body with a possible effect started (or after COMMIT) the outcome is unknown and a retry can repeat the effect.
    const unknownOutcome = error.afterEffect;
    try {
      onDiagnostic?.({ operation: 'mcp', stage: 'execute', category: 'timeout', recovery: unknownOutcome ? 'inspect_outcome' : 'retry',
        outcome: unknownOutcome ? 'unknown' : 'failed',
        detail: context.label && DIAGNOSTIC_DETAIL_PATTERN.test(`code:MCP_REQUEST_TIMEOUT:in:${context.label}`) ? `code:MCP_REQUEST_TIMEOUT:in:${context.label}` : 'code:MCP_REQUEST_TIMEOUT' }, identity);
    } catch { /* Diagnostics cannot affect the response. */ }
    return {
      httpStatus: 504,
      body: { jsonrpc: '2.0', id, error: { code: -32000, message: 'MCP request timed out.',
        data: unknownOutcome ? { code: 'MCP_REQUEST_TIMEOUT', retryable: false, outcome: 'unknown' } : { code: 'MCP_REQUEST_TIMEOUT', retryable: true } } },
    };
  }
  if (error instanceof McpDomainError) {
    if (error.code === 'AUTH_INVALID' || error.code === 'REVOKED' || error.code === 'EXPIRED') {
      return {
        httpStatus: 401,
        body: {
          jsonrpc: '2.0',
          id,
          error: { code: -32001, message: error.message, data: { code: error.code } },
        },
      };
    }
    if (error.code === 'SCOPE_DENIED' || error.code === 'PERMISSION_DENIED' || error.code === 'APPROVAL_REQUIRED') {
      return {
        httpStatus: 403,
        body: {
          jsonrpc: '2.0',
          id,
          error: { code: -32003, message: error.message, data: { code: error.code } },
        },
      };
    }
    if (error.code === 'CONTROL_CHANGED') {
      return {
        httpStatus: 409,
        body: {
          jsonrpc: '2.0',
          id,
          error: { code: -32009, message: 'Account control changed during the request; the client may retry.', data: { code: error.code } },
        },
      };
    }
    if (error.code === 'RATE_LIMITED') {
      return {
        httpStatus: 429,
        body: {
          jsonrpc: '2.0',
          id,
          error: { code: -32005, message: error.message, data: { code: error.code } },
        },
      };
    }
    if (error.code === 'INVALID_INPUT' || error.code === 'MCP_INVALID_ACCOUNT_SCOPE') {
      return {
        httpStatus: 400,
        body: {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: error.message, data: { code: error.code } },
        },
      };
    }
  }
  // The safe detail (code or name, fingerprint, throw site) keeps the cause. The exception text never leaves diagnosticFailure.
  // A lock timeout after an effect can have happened (a McpDomainError from withMcpTransaction, or a raw 55P03 of a tool body): the
  // outcome is unknown and a retry can repeat the effect, so the result is not retryable. It writes runtime_error with the call label.
  const afterEffect = (error instanceof McpDomainError && error.code === 'MCP_LOCK_TIMEOUT_AFTER_EFFECT') || isLockTimeoutError(error);
  try {
    const diagnostic = diagnosticFailure('mcp', 'execute', error, afterEffect ? 'unknown' : 'failed');
    // The call label joins the detail when the result stays inside the bounded slug pattern.
    const labelled = context.label ? `${diagnostic.detail ? `${diagnostic.detail}:` : ''}in:${context.label}` : undefined;
    onDiagnostic?.(labelled && DIAGNOSTIC_DETAIL_PATTERN.test(labelled) ? { ...diagnostic, detail: labelled } : diagnostic, identity);
  }
  catch { /* Diagnostics cannot affect the response or disclose the exception. */ }
  if (afterEffect) {
    return {
      httpStatus: 500,
      body: {
        jsonrpc: '2.0',
        id,
        error: {
          code: MCP_LOCK_TIMEOUT_AFTER_EFFECT_JSONRPC_CODE,
          message: 'The database was busy after the tool started; the outcome is unknown.',
          data: { code: 'MCP_LOCK_TIMEOUT_AFTER_EFFECT', retryable: false, outcome: 'unknown' },
        },
      },
    };
  }
  return {
    httpStatus: 500,
    body: {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32603,
        message: 'Internal MCP server error.',
      },
    },
  };
}
