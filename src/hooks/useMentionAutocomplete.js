import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { activeMention, insertMention } from "../lib/fileMentions";
import {
  filterFiles,
  loadProjectFiles,
  projectFilesKey,
  NO_FILES,
} from "../lib/projectFiles";

// Files offered at once in the popup.
const MAX_MENTION_MATCHES = 8;

/**
 * The `@`-mention autocomplete for the composer.
 *
 * `sync(value, caret)` recomputes the token from the textarea's own value and
 * caret, so the popup follows the cursor rather than just the last keystroke;
 * `resync()` does the same from the ref (used on click). The popup owns
 * arrows/Enter/Tab/Escape only while it has a match — with no match, Enter
 * still sends.
 */
export function useMentionAutocomplete({
  input,
  codebase,
  projectRoots,
  textareaRef,
  setInput,
}) {
  const [mention, setMention] = useState(null);
  const [files, setFiles] = useState(NO_FILES);
  const [activeIndex, setActiveIndex] = useState(0);
  // The `@` the user Escaped out of, so the popup stays closed while the caret
  // remains in that same token.
  const dismissedRef = useRef(null);

  // Load the index for the attached roots. The dep is `projectFilesKey` (a
  // string) rather than the array, so a parent's fresh array identity doesn't
  // re-fire the walk on every render.
  const rootsKey = projectFilesKey(projectRoots);
  useEffect(() => {
    if (!codebase || !rootsKey) {
      setFiles(NO_FILES);
      return;
    }
    let alive = true;
    loadProjectFiles(projectRoots).then((list) => {
      if (alive) setFiles(list);
    });
    return () => {
      alive = false;
    };
    // `projectRoots` is read through `rootsKey` above, so it is intentionally
    // not a dependency — re-running on its array identity would defeat the key.
  }, [codebase, rootsKey]);

  const matches = useMemo(
    () =>
      mention ? filterFiles(files, mention.query, MAX_MENTION_MATCHES) : [],
    [mention, files],
  );
  const open = mention !== null && matches.length > 0;

  const sync = useCallback(
    (value, caret) => {
      if (!codebase) {
        setMention(null);
        return;
      }
      const found = activeMention(value, caret ?? value.length);
      if (!found) {
        dismissedRef.current = null;
        setMention(null);
        return;
      }
      if (dismissedRef.current === found.start) {
        setMention(null);
        return;
      }
      setMention(found);
      setActiveIndex(0);
    },
    [codebase],
  );

  const resync = useCallback(() => {
    const el = textareaRef.current;
    if (el) sync(el.value, el.selectionStart);
  }, [sync, textareaRef]);

  // After a send the composer is empty; `sync` clears the dismissal itself the
  // next time the caret is outside a token.
  const reset = useCallback(() => setMention(null), []);

  const pick = useCallback(
    (file) => {
      if (!file || !mention) return;
      const { text, caret } = insertMention(input, mention, file);
      setInput(text);
      dismissedRef.current = null;
      setMention(null);
      setActiveIndex(0);
      // Put the caret back after the inserted path, the same way the prefill
      // effect moves it.
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        el.selectionStart = caret;
        el.selectionEnd = caret;
      });
    },
    [input, mention, setInput, textareaRef],
  );

  /** True when the popup consumed the key. */
  const handleKeyDown = (e) => {
    if (!open) return false;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((i) => (i + 1) % matches.length);
      return true;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((i) => (i - 1 + matches.length) % matches.length);
      return true;
    }
    if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      pick(matches[activeIndex] || matches[0]);
      return true;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      dismissedRef.current = mention.start;
      setMention(null);
      return true;
    }
    return false;
  };

  return {
    open,
    matches,
    activeIndex,
    setActiveIndex,
    mention,
    sync,
    resync,
    pick,
    reset,
    handleKeyDown,
  };
}
