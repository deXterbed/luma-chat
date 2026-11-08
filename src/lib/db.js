// Renderer-side DB client — wraps Tauri invoke calls.
// Falls back gracefully in browser/dev contexts where Tauri isn't available.

const isTauri = typeof window !== "undefined" && window.__TAURI_INTERNALS__;

async function invoke(cmd, args = {}) {
  if (!isTauri) return null;
  const { invoke: tauriInvoke } = await import("@tauri-apps/api/core");
  return tauriInvoke(cmd, args);
}

const noop = async () => {};

export const db = {
  loadSessions: () => invoke("load_sessions").then((r) => r ?? []),
  loadSessionMessages: (sid) =>
    invoke("load_session_messages", { sessionId: sid }).then(
      (r) => r ?? { messages: [], sideChats: [] },
    ),
  saveSession: (s) =>
    invoke("save_session", {
      id: s.id,
      title: s.title,
      model: s.model,
      // null means "no per-chat choice" — the title/model edit paths pass it,
      // and the DB keeps whatever the toggle last wrote (see
      // `set_session_web_search`).
      webSearch: s.webSearch ?? null,
    }).catch(noop),
  // Per-chat web search toggle. Separate commands because sessions and side
  // chats live in different tables; a title/model edit can't clobber either.
  setSessionWebSearch: (sid, enabled) =>
    invoke("set_session_web_search", { sessionId: sid, enabled }).catch(noop),
  setSideChatWebSearch: (scid, enabled) =>
    invoke("set_side_chat_web_search", { sideChatId: scid, enabled }).catch(noop),
  setSideChatTitle: (scid, title) =>
    invoke("set_side_chat_title", { sideChatId: scid, title }).catch(noop),
  updateSessionActivity: (id) =>
    invoke("update_session_activity", { id }).catch(noop),
  saveMessages: (sid, msgs) =>
    invoke("save_messages", { sessionId: sid, messages: msgs }).catch(noop),
  deleteSession: (id) => invoke("delete_session", { id }).catch(noop),
  upsertSideChat: (sid, sc, pos) =>
    invoke("upsert_side_chat", {
      sessionId: sid,
      sideChat: {
        id: sc.id,
        model: sc.model,
        parentSideChatId: sc.parentSideChatId ?? null,
      },
      position: pos,
    }).catch(noop),
  saveSideChatMessages: (scid, msgs) =>
    invoke("save_side_chat_messages", {
      sideChatId: scid,
      messages: msgs,
    }).catch(noop),
  setActiveSideChat: (sid, scid) =>
    invoke("set_active_side_chat", {
      sessionId: sid,
      sideChatId: scid,
    }).catch(noop),
  deleteSideChat: (id) => invoke("delete_side_chat", { id }).catch(noop),
  loadCustomModels: () => invoke("load_custom_models").then((r) => r ?? []),
  addCustomModel: (name) => invoke("add_custom_model", { name }).catch(noop),
  removeCustomModel: (name) =>
    invoke("remove_custom_model", { name }).catch(noop),
  loadSettings: () => invoke("load_settings").then((r) => r ?? {}),
  saveSetting: (key, value) =>
    invoke("save_setting", { key, value }).catch(noop),
  exportChats: (path) => invoke("export_chats", { path }),
  importChats: (path) => invoke("import_chats", { path }),
  // Codebase mode. `validateProjectRoot` deliberately does NOT swallow its
  // rejection — the attach flow needs the reason (not a folder, `/`, `$HOME`,
  // Luma's own data dir). It resolves to the canonical path to store, or null
  // outside Tauri (browser dev).
  validateProjectRoot: (path) => invoke("validate_project_root", { path }),
  setProjectRoots: (sid, roots) =>
    invoke("set_project_roots", { sessionId: sid, roots }).catch(noop),
  // The `@`-mention index for the composer: every file in the attached roots,
  // as display paths (`src/lib/db.rs`, or `web:src/app.ts` for multiple roots).
  // Not a model tool — the renderer filters it for autocomplete.
  listProjectFiles: (roots) =>
    invoke("list_project_files", { roots }).then((r) => r ?? []),
  // Agent log. `appendAgentLog` never rejects: logging is best-effort and must
  // not be able to fail a chat turn.
  appendAgentLog: (lines) => invoke("append_agent_log", { lines }).catch(noop),
  agentLogPath: () => invoke("agent_log_path").catch(() => null),
  clearAgentLog: () => invoke("clear_agent_log").catch(noop),
};
