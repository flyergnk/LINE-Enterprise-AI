import { HERMES_DEFAULT_TOOLSETS, HERMES_TOOLSET_LIMIT, HERMES_TOOLSET_NAME_PATTERN } from '@line-agent/contracts';
import type { SettingsRepository } from '@line-agent/database';

/**
 * Stage 6a: the Hermes tool whitelist policy (the app_settings row `hermes_tool_policy`, jsonb `{toolsets:[...]}`).
 *
 * The row is admin-controlled content and must never reach the CLI arguments unvalidated: every unusable row falls
 * back to the built-in defaults, so a Hermes job always runs with a usable tool whitelist instead of failing or
 * silently running with the CLI defaults.
 *
 * A fallback is reported with a fixed reason code only; the stored list content is never logged. The diagnostic
 * pipeline is a controlled enumeration (SafeDiagnostic.detail must match /^[A-Za-z0-9_.:-]{1,160}$/ and callers must
 * never put caller-controlled text in it — see packages/contracts/src/diagnostics.ts), and a settings row can hold
 * arbitrary hand-typed strings. The reason code tells the operator WHY the fallback happened; the settings UI
 * (stage 6b) shows the actual row for content-level review.
 */

/**
 * The built-in default whitelist: pure Python plus the auxiliary toolsets, no search (the settings UI widens it later).
 * The canonical list lives in contracts so the settings page (stage 6b) offers the same names; re-exported to keep the stage-6a import path.
 */
export { HERMES_DEFAULT_TOOLSETS };

/** The app_settings key of the policy row. */
export const HERMES_TOOL_POLICY_KEY = 'hermes_tool_policy';

/** Every fallback reason has a fixed diagnostic code; the codes never carry the stored list content. */
export const HERMES_TOOL_POLICY_INVALID_CODES = {
  shape: 'HERMES_TOOL_POLICY_INVALID_SHAPE',
  empty: 'HERMES_TOOL_POLICY_INVALID_EMPTY',
  limit: 'HERMES_TOOL_POLICY_INVALID_LIMIT',
  name: 'HERMES_TOOL_POLICY_INVALID_NAME',
  read: 'HERMES_TOOL_POLICY_READ_FAILED',
  /** Stage 7a: the toolsets column of one user_tool_policies row is unusable; that user's job falls back to the global policy. */
  userInvalid: 'HERMES_USER_TOOL_POLICY_INVALID',
} as const;

export type HermesToolPolicyInvalidReason = 'shape' | 'empty' | 'limit' | 'name';

export type HermesToolPolicyResolution = {
  /** The toolset list to run with: the stored one when valid, otherwise the built-in defaults. */
  toolsets: string[];
  /** The fallback reason when the stored row is unusable; absent when the row is missing or fully valid. */
  invalid?: HermesToolPolicyInvalidReason;
};

/** Resolve the policy row to the toolset list of a run. Pure function; the row is unknown-typed on purpose. */
export function resolveHermesToolPolicy(raw: unknown): HermesToolPolicyResolution {
  const fallback = (invalid?: HermesToolPolicyInvalidReason): HermesToolPolicyResolution =>
    invalid ? { toolsets: [...HERMES_DEFAULT_TOOLSETS], invalid } : { toolsets: [...HERMES_DEFAULT_TOOLSETS] };
  if (raw === null || raw === undefined) return fallback();
  if (typeof raw !== 'object' || Array.isArray(raw)) return fallback('shape');
  const candidate = (raw as { toolsets?: unknown }).toolsets;
  if (!Array.isArray(candidate)) return fallback('shape');
  if (candidate.length === 0) return fallback('empty');
  if (candidate.length > HERMES_TOOLSET_LIMIT) return fallback('limit');
  for (const name of candidate) {
    if (typeof name !== 'string' || !HERMES_TOOLSET_NAME_PATTERN.test(name)) return fallback('name');
  }
  return { toolsets: [...candidate] };
}

/** Read the policy row through the settings repository; the caller decides what a read failure means. */
export function readHermesToolPolicy(settings: SettingsRepository): Promise<unknown | null> {
  return settings.getAppSetting(HERMES_TOOL_POLICY_KEY);
}

/** Wrap a reason into an Error whose fixed code becomes the diagnostic detail (`code:<CODE>` in diagnosticFailure). */
export function hermesToolPolicyError(code: string): Error {
  const error = new Error(code);
  Object.defineProperty(error, 'code', { value: code, configurable: true, writable: true });
  return error;
}