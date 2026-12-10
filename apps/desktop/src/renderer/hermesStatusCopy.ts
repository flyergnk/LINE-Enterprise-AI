import type { ProviderStatus } from '@line-agent/contracts';

/** Localized copy keys for the Hermes panel status hint (EN/zh-TW in desktop-copy.ts; ja/ko in the part catalogs). */
export type HermesStatusCopyKey = 'hermesProfileMissing' | 'hermesCheckFailed';

/** The fixed detail string the bridge reports (status logged_out) when the dedicated Hermes profile directory is missing. */
const HERMES_PROFILE_MISSING_DETAIL = 'The dedicated Hermes profile is missing.';

/**
 * Maps a Hermes provider status to the localized copy key shown by the panel, so the
 * renderer never displays the bridge's raw English detail. The known profile-missing
 * state gets its own copy; every other non-null detail (home folder not set, path not
 * a directory, probe exception, or any unknown string) falls back to the generic
 * check-failed copy. Returns null when no hint is shown: an authenticated provider is
 * expressed by the status badge alone, and a null detail has nothing to explain.
 */
export function hermesStatusCopyKey(status: ProviderStatus['status'], detail: string | null): HermesStatusCopyKey | null {
  if (status === 'logged_in' || !detail) return null;
  if (status === 'logged_out' && detail === HERMES_PROFILE_MISSING_DETAIL) return 'hermesProfileMissing';
  return 'hermesCheckFailed';
}
