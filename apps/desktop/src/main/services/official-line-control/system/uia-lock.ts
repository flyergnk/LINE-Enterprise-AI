// UIA lock component: one holder at a time for every operation that uses the official LINE client.
// Spec (official-line-uia.md): the wrapper never sends a second request to a running LineUia.exe, and two operations must not drive the
// official LINE screen at the same time. The find flow runs inside this lock. The later send queue takes the same lock object, so find and
// send never overlap. LineBridge has no such lock: its find tool called LineUia outside the send queue (difference, see the phase report).
// The lock keeps no state besides the end of the waiting line, and it stores no chat data.

/** Error codes of the UIA lock component. */
export const UIA_LOCK_ERROR_CODES = ['official_line_lock_cancelled'] as const;
export type UiaLockErrorCode = typeof UIA_LOCK_ERROR_CODES[number];

export type UiaLockResult<T> = { ok: true; value: T } | { ok: false; code: UiaLockErrorCode };

export interface UiaLock {
  /**
   * Runs `work` when no other holder runs. The holders run in the order of the calls.
   * A call whose signal is aborted before `work` starts does not run `work` and returns `official_line_lock_cancelled`.
   * An error of `work` is thrown to the caller after the lock is free again.
   */
  runExclusive<T>(work: () => Promise<T>, signal: AbortSignal): Promise<UiaLockResult<T>>;
}

export function createUiaLock(): UiaLock {
  let tail: Promise<void> = Promise.resolve();
  return {
    async runExclusive<T>(work: () => Promise<T>, signal: AbortSignal): Promise<UiaLockResult<T>> {
      if (signal.aborted) return { ok: false, code: 'official_line_lock_cancelled' };
      const previous = tail;
      let release!: () => void;
      tail = new Promise<void>((resolve) => { release = resolve; });
      const acquired = await new Promise<boolean>((resolve) => {
        const onAbort = (): void => resolve(false);
        signal.addEventListener('abort', onAbort, { once: true });
        void previous.then(() => { signal.removeEventListener('abort', onAbort); resolve(true); });
      });
      if (!acquired || signal.aborted) {
        // The waiting line must go on after this call: pass the turn on when the previous holder ends.
        void previous.then(release);
        return { ok: false, code: 'official_line_lock_cancelled' };
      }
      try {
        return { ok: true, value: await work() };
      } finally {
        release();
      }
    },
  };
}
