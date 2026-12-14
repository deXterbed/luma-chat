import { useEffect, useState } from "react";
import { matchCommands } from "../lib/commands";

/**
 * The `/` command palette.
 *
 * It opens while the composer holds a bare `/token` with no whitespace yet —
 * type a space (to add args) and it steps out of the way so Enter sends
 * normally. It owns arrows/Tab/Enter/Escape only while it is open, and
 * `handleKeyDown` reports whether it consumed the key.
 *
 * Every edit to the input clears the highlight and any Escape dismissal, which
 * also covers the post-send empty input.
 */
export function useCommandPalette({ input, isStreaming, setInput, send }) {
  const [index, setIndex] = useState(0);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    setIndex(0);
    setDismissed(false);
  }, [input]);

  const prefix = /^\/\S*$/.test(input) ? input : null;
  const matches =
    prefix && !dismissed && !isStreaming ? matchCommands(prefix) : [];
  const open = matches.length > 0;
  // Clamped rather than stored, so a shrinking match list never leaves the
  // highlight past the end.
  const activeIndex = Math.min(index, Math.max(matches.length - 1, 0));

  /** True when the palette consumed the key. */
  const handleKeyDown = (e) => {
    if (!open) return false;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      setIndex((i) => (i + 1) % matches.length);
      return true;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setIndex((i) => (i - 1 + matches.length) % matches.length);
      return true;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      setDismissed(true);
      return true;
    }
    if (e.key === "Tab") {
      // Complete in place (the trailing space closes the palette) so the user
      // can append args, e.g. "/summarise keep it to 3 bullets".
      e.preventDefault();
      setInput(matches[activeIndex].name + " ");
      return true;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      send(matches[activeIndex].name);
      return true;
    }
    return false;
  };

  return {
    open,
    matches,
    activeIndex,
    setActiveIndex: setIndex,
    handleKeyDown,
  };
}
