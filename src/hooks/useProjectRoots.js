import { useEffect, useState } from "react";
import { db } from "../lib/db";
import { basename } from "../lib/paths";
import { loadModelWindow } from "../lib/modelContext";
import { useSessionStore } from "../store/sessionStore";
import { useSettingsStore } from "../store/settingsStore";

// An empty value or a loopback host means the model runs on this machine, so
// nothing read from the project leaves it.
function isLocalOllama(url) {
  if (!url || !url.trim()) return true;
  try {
    const host = new URL(url.includes("://") ? url : `http://${url}`).hostname;
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "0.0.0.0"
    );
  } catch {
    return false;
  }
}

/**
 * A pane's project folders: attaching (append, never replace), detaching one
 * chip at a time, which roots are missing on this machine, and the notice
 * shown when a folder is attached to a remote Ollama server.
 *
 * The roots themselves are derived by the caller (pane store, or the session's
 * for a side chat) and passed in; every write here goes to both the pane and,
 * when there is a session row yet, the session — see the "Every ChatPane must
 * be given sessionId" recipe.
 */
export function useProjectRoots({ store, sessionId, projectRoots, model }) {
  const setPaneProjectRoots = store((s) => s.setProjectRoots);
  const setSessionProjectRoots = useSessionStore((s) => s.setProjectRoots);
  const projectRemoteNoticeAck = useSettingsStore(
    (s) => s.projectRemoteNoticeAck,
  );
  const [projectNotice, setProjectNotice] = useState(null);
  const [attachError, setAttachError] = useState(null);
  // Roots restored from a backup may point at folders that aren't on this
  // machine. The same command that gates attaching answers "does it exist", so
  // each chip can say so without a second existence check that could disagree.
  const [missingRoots, setMissingRoots] = useState([]);

  useEffect(() => {
    if (projectRoots.length === 0) {
      setMissingRoots([]);
      return;
    }
    let cancelled = false;
    // Every root, not just the first: a restored session can lose any of them,
    // and each chip reports on itself.
    Promise.all(
      projectRoots.map((root) =>
        db.validateProjectRoot(root).then(
          () => null,
          () => root,
        ),
      ),
    ).then((results) => {
      if (!cancelled) setMissingRoots(results.filter(Boolean));
    });
    return () => {
      cancelled = true;
    };
  }, [projectRoots]);

  // Attaching *appends*: a second folder is an addition to the root set, not a
  // replacement for it. The picker allows a multi-select, so one trip can add
  // several at once.
  const handleAttachProject = async () => {
    setAttachError(null);
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({ directory: true, multiple: true });
      if (!picked) return;
      const paths = Array.isArray(picked) ? picked : [picked];
      // Rust owns the validation (exists, is a directory, not `/`, not $HOME,
      // not Luma's own data dir) and returns the canonical path to store. One
      // bad pick in a multi-select must not discard the good ones, so failures
      // are collected and reported rather than thrown.
      const added = [];
      const failed = [];
      for (const path of paths) {
        try {
          const canonical = await db.validateProjectRoot(path);
          if (!canonical) {
            failed.push(
              `${basename(path)} (attaching a folder needs the desktop app)`,
            );
          } else if (
            !projectRoots.includes(canonical) &&
            !added.includes(canonical)
          ) {
            added.push(canonical);
          }
        } catch (err) {
          failed.push(`${basename(path)} — ${err?.message || err}`);
        }
      }
      if (failed.length > 0) {
        setAttachError(`Not attached: ${failed.join("; ")}`);
      }
      if (added.length === 0) return;
      const roots = [...projectRoots, ...added];
      setPaneProjectRoots(roots);
      if (sessionId) setSessionProjectRoots(sessionId, roots);
      const { ollamaUrl } = useSettingsStore.getState();
      if (!isLocalOllama(ollamaUrl) && !projectRemoteNoticeAck) {
        setProjectNotice(
          "Files Luma reads go to your Ollama server, not just to this machine. Read-only, but not private.",
        );
        useSettingsStore.getState().ackProjectRemoteNotice();
      }
    } catch (err) {
      setAttachError(err?.message || String(err));
    }
  };

  // One folder at a time: each chip carries its own detach, so removing one
  // never silently drops the others. Emptying the set is what leaves Codebase
  // mode, since the roots *are* the mode.
  const handleDetachProject = (root) => {
    setAttachError(null);
    setProjectNotice(null);
    const roots = projectRoots.filter((r) => r !== root);
    setPaneProjectRoots(roots);
    if (sessionId) setSessionProjectRoots(sessionId, roots);
  };

  // Codebase mode needs the model's real context window to size itself, and
  // reading it is a round trip — so warm it here, on attach and on model change,
  // rather than making the first message wait. `useStreamingChat` reads the
  // cached value synchronously and falls back to the setting until it lands.
  useEffect(() => {
    if (projectRoots.length === 0 || !model) return;
    loadModelWindow(model);
  }, [projectRoots, model]);

  return {
    projectNotice,
    setProjectNotice,
    attachError,
    setAttachError,
    missingRoots,
    handleAttachProject,
    handleDetachProject,
  };
}
