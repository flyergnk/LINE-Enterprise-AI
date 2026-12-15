// Operation frame hooks (spec: while an operation drives the official LINE client, a click-through frame shows around its window).
// The dispatchers do not know the frame. They call the two optional hooks of their deps; the assembly point connects the hooks to the frame.
// The hooks never throw into the flow: a failed frame must not change the result of an item. The end hook runs on every exit of the work
// (a result, a failure code and a thrown error).

export interface OperationFrameHooks {
  /** The UIA work of one item starts (the lock is held and the guards passed). */
  onOperationStart?(): void;
  /** The UIA work of one item ended (any way). Calling it without a start is allowed. */
  onOperationEnd?(): void;
}

/** Runs `work` between the start hook and the end hook. A throw of a hook is ignored; a throw of `work` goes to the caller after the end hook ran. */
export async function runWithOperationFrame<T>(hooks: OperationFrameHooks, work: () => Promise<T>): Promise<T> {
  try { hooks.onOperationStart?.(); } catch { /* the frame is only a reminder */ }
  try {
    return await work();
  } finally {
    try { hooks.onOperationEnd?.(); } catch { /* the frame is only a reminder */ }
  }
}
