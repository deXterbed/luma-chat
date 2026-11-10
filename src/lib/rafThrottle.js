/**
 * Coalesce a burst of values into at most one `apply` per animation frame.
 *
 * Streaming models emit tokens far faster than a 60fps paint, and each write is
 * a store update that re-renders every message bubble, so pushing straight
 * through pegs the main thread. This keeps the latest value and writes it on
 * the next frame.
 *
 * `flush()` is what a run calls on its way out. It writes even when `signal` is
 * aborted: a cancelled frame would otherwise leave the last chunk unrecorded,
 * and on abort that chunk is part of what gets saved.
 */
export function createRafThrottle({ signal, apply }) {
  const pending = { value: null, frame: null };

  const onFrame = () => {
    pending.frame = null;
    if (signal.aborted) return;
    if (pending.value !== null) {
      apply(pending.value);
      pending.value = null;
    }
  };

  return {
    push(value) {
      pending.value = value;
      if (pending.frame === null) pending.frame = requestAnimationFrame(onFrame);
    },
    flush() {
      if (pending.frame !== null) {
        cancelAnimationFrame(pending.frame);
        pending.frame = null;
      }
      if (pending.value !== null) {
        apply(pending.value);
        pending.value = null;
      }
    },
  };
}
