// Environment check component: LineUia `version`. Reads the version of the official LINE, tells if the version is in the whitelist,
// and returns the result of every structure checkpoint. It changes nothing on the screen.
// It depends only on the uia-client interface. The response holds codes, versions and numbers only.
import { uiaCauseOf, type UiaClient, type UiaResponse } from '../uia-client.js';

/**
 * Error codes of the environment check. The code of the lower layer (LineUia, uia-client) is in `cause`.
 * - `environment_check_line_not_running`: no LINE process or no main window (cause: uia_line_not_running, uia_main_window_not_found).
 * - `environment_check_version_unsupported`: the LINE version is not in the whitelist (cause: uia_version_unsupported).
 * - `environment_check_structure_mismatch`: a structure checkpoint failed (cause: uia_structure_mismatch).
 * - `environment_check_failed`: other failure (cause: for example uia_whitelist_invalid, uia_line_version_ambiguous, uia_client_timeout).
 * - `environment_check_bad_response`: the success response has no required field.
 */
export const ENVIRONMENT_CHECK_ERROR_CODES = ['environment_check_line_not_running', 'environment_check_version_unsupported',
  'environment_check_structure_mismatch', 'environment_check_failed', 'environment_check_bad_response'] as const;
export type EnvironmentCheckErrorCode = typeof ENVIRONMENT_CHECK_ERROR_CODES[number];

/** One checkpoint result of LineUia: `matched` and `reason` are present only when the checkpoint applies (`reason` only on `fail`). */
export interface EnvironmentCheckpoint {
  id: string;
  window: string;
  status: 'pass' | 'fail' | 'not_applicable';
  matched?: number;
  reason?: string;
}

export type EnvironmentCheckResult =
  | { ok: true; version: string; supported: true; checkpoints: EnvironmentCheckpoint[] }
  | {
    ok: false;
    code: EnvironmentCheckErrorCode;
    cause?: string;
    /** The LINE version, when LineUia read it. */
    version?: string;
    /** `uia_version_unsupported` only: the versions of the whitelist. */
    supportedVersions?: string[];
    /** `uia_structure_mismatch` only: the ids of the failed checkpoints and the result of every checkpoint. */
    failed?: string[];
    checkpoints?: EnvironmentCheckpoint[];
  };

export interface EnvironmentChecker {
  check(signal: AbortSignal): Promise<EnvironmentCheckResult>;
}

const LINE_NOT_RUNNING_CAUSES: ReadonlySet<string> = new Set(['uia_line_not_running', 'uia_main_window_not_found']);

/** Pure function: failure code of LineUia -> code of the environment check. */
export function environmentCheckCode(cause: string): EnvironmentCheckErrorCode {
  if (LINE_NOT_RUNNING_CAUSES.has(cause)) return 'environment_check_line_not_running';
  if (cause === 'uia_version_unsupported') return 'environment_check_version_unsupported';
  if (cause === 'uia_structure_mismatch') return 'environment_check_structure_mismatch';
  return 'environment_check_failed';
}

function stringList(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((item) => typeof item === 'string') ? (value as string[]) : null;
}

/** Pure function: the checkpoint list of a LineUia response; null when the shape is wrong. */
export function parseCheckpoints(value: unknown): EnvironmentCheckpoint[] | null {
  if (!Array.isArray(value)) return null;
  const result: EnvironmentCheckpoint[] = [];
  for (const item of value) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return null;
    const record = item as Record<string, unknown>;
    if (typeof record.id !== 'string' || typeof record.window !== 'string') return null;
    if (record.status !== 'pass' && record.status !== 'fail' && record.status !== 'not_applicable') return null;
    result.push({
      id: record.id, window: record.window, status: record.status,
      ...(typeof record.matched === 'number' && Number.isInteger(record.matched) ? { matched: record.matched } : {}),
      ...(typeof record.reason === 'string' ? { reason: record.reason } : {}),
    });
  }
  return result;
}

function failureOf(response: Extract<UiaResponse, { ok: false }>): EnvironmentCheckResult {
  const supportedVersions = stringList(response.supportedVersions);
  const failed = stringList(response.failed);
  const checkpoints = parseCheckpoints(response.checkpoints);
  return {
    ok: false, code: environmentCheckCode(response.code), cause: uiaCauseOf(response),
    ...(typeof response.version === 'string' ? { version: response.version } : {}),
    ...(supportedVersions ? { supportedVersions } : {}),
    ...(failed ? { failed } : {}),
    ...(checkpoints ? { checkpoints } : {}),
  };
}

export function createEnvironmentChecker(client: UiaClient): EnvironmentChecker {
  return {
    async check(signal) {
      const response = await client.request('version', {}, signal);
      if (!response.ok) return failureOf(response);
      const checkpoints = parseCheckpoints(response.checkpoints);
      if (typeof response.version !== 'string' || response.supported !== true || checkpoints === null) {
        return { ok: false, code: 'environment_check_bad_response', ...(typeof response.version === 'string' ? { version: response.version } : {}) };
      }
      return { ok: true, version: response.version, supported: true, checkpoints };
    },
  };
}
