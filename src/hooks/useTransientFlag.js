import { useCallback, useEffect, useState } from "react";

/**
 * A boolean that switches itself off after `duration` ms — the "Copied" /
 * "Delete again to confirm" kind of feedback. Returns `[on, show, hide]` so a
 * caller can also dismiss it early (confirming a deletion, say) without
 * waiting out the timer.
 *
 * The timer lives in an effect keyed on the flag, so `show()` twice keeps one
 * timer and unmounting cancels it.
 */
export function useTransientFlag(duration) {
  const [on, setOn] = useState(false);

  useEffect(() => {
    if (!on) return;
    const id = setTimeout(() => setOn(false), duration);
    return () => clearTimeout(id);
  }, [on, duration]);

  const show = useCallback(() => setOn(true), []);
  const hide = useCallback(() => setOn(false), []);

  return [on, show, hide];
}
