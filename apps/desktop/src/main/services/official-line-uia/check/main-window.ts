// Main-window wrapper of the environment check. When the main window of the official LINE is closed (LINE stays in the tray),
// the wrapper calls `show_main` once, puts the foreground window back, and runs the inner check one more time.
// It depends only on the uia-client interface and the inner EnvironmentChecker. The response holds codes only (no path).
import { uiaCauseOf, type UiaClient } from '../uia-client.js';
import type { EnvironmentChecker, EnvironmentCheckResult } from './environment.js';

const MAIN_WINDOW_CLOSED_CAUSE = 'uia_main_window_not_found';

/**
 * Wrap an environment checker. One `check()` calls `show_main` at most once.
 * Order: foreground -> show_main -> restore_foreground -> the inner check again.
 * When `show_main` fails: `{ ok: false, code: 'environment_check_main_window_not_found', cause: <show_main code> }`.
 */
export function createMainWindowRestoringChecker(inner: EnvironmentChecker, client: UiaClient): EnvironmentChecker {
  return {
    async check(signal) {
      const first = await inner.check(signal);
      if (first.ok || first.cause !== MAIN_WINDOW_CLOSED_CAUSE) return first;
      if (signal.aborted) return first;
      const foreground = await client.request('foreground', {}, signal);
      const previous = foreground.ok && typeof foreground.hwnd === 'number' && Number.isInteger(foreground.hwnd) && foreground.hwnd > 0 ? foreground.hwnd : null;
      const shown = await client.request('show_main', {}, signal);
      // The restore result never changes the outcome (same as the send flow).
      if (previous !== null) await client.request('restore_foreground', { prev: previous }, signal).catch(() => undefined);
      if (!shown.ok) {
        const failure: EnvironmentCheckResult = { ok: false, code: 'environment_check_main_window_not_found', cause: uiaCauseOf(shown) };
        return failure;
      }
      let result = await inner.check(signal);
      // The main window can show in UIA before its content is loaded: after a real restore, repeat the check while the structure does not match.
      if (shown.shown === true) {
        const deadline = Date.now() + STRUCTURE_RETRY_TOTAL_MS;
        while (!result.ok && result.cause === STRUCTURE_MISMATCH_CAUSE && !signal.aborted && Date.now() + STRUCTURE_RETRY_INTERVAL_MS <= deadline) {
          await waitOrAbort(STRUCTURE_RETRY_INTERVAL_MS, signal);
          if (signal.aborted) break;
          result = await inner.check(signal);
        }
      }
      return result;
    },
  };
}

const STRUCTURE_MISMATCH_CAUSE = 'uia_structure_mismatch';
const STRUCTURE_RETRY_INTERVAL_MS = 500;
const STRUCTURE_RETRY_TOTAL_MS = 5000;

/** Wait for `ms`, or until the signal aborts (whichever is first). */
function waitOrAbort(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(); return; }
    const done = (): void => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}
