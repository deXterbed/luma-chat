import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Keeps a transcript pinned to the bottom, without fighting the user.
 *
 * - A new message always scrolls (opening a session, sending a turn).
 * - In-place growth (streaming tokens) only scrolls when auto-scroll is on and
 *   the user is near the bottom, so reading back through a long answer is not
 *   yanked away every token.
 * - `markSent()` grants one scroll for the next update, for the case where the
 *   user had scrolled up and then sent a message.
 *
 * Returns the ref to put on the scroll container, the toggle state, and
 * `toggle`/`markSent` actions.
 */
export function useAutoScroll(messages) {
  const [enabled, setEnabled] = useState(false);
  const containerRef = useRef(null);
  const nearBottomRef = useRef(true);
  const justSentRef = useRef(false);
  // A jump in message count (loading a session, sending) is "new content was
  // added", as distinct from a token update that grows `content` in place.
  const prevCountRef = useRef(0);

  useEffect(() => {
    const grew = messages.length > prevCountRef.current;
    prevCountRef.current = messages.length;

    if (grew || (enabled && nearBottomRef.current) || justSentRef.current) {
      justSentRef.current = false;
      // Next frame, so the new message is mounted and scrollHeight is final.
      requestAnimationFrame(() => {
        if (containerRef.current) {
          containerRef.current.scrollTop = containerRef.current.scrollHeight;
        }
      });
    }
  }, [messages, enabled]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onScroll = () => {
      nearBottomRef.current =
        el.scrollHeight - el.scrollTop - el.clientHeight < 50;
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  const toggle = useCallback(() => {
    setEnabled((v) => {
      // Switching it on should take effect now, not on the next token.
      if (!v && containerRef.current) {
        nearBottomRef.current = true;
        containerRef.current.scrollTop = containerRef.current.scrollHeight;
      }
      return !v;
    });
  }, []);

  const markSent = useCallback(() => {
    justSentRef.current = true;
  }, []);

  return { containerRef, enabled, toggle, markSent };
}
