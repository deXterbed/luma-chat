import { create } from "zustand";
import { v4 as uuidv4 } from "uuid";
import { db } from "../lib/db";
import { streamChat } from "../lib/ollama";
import { buildTitleMessages, parseTitle } from "../lib/chatTitle";
import {
  getSideChatStore,
  deleteSideChatStore,
  rememberWebSearch,
} from "./chatStore";
import { useSettingsStore } from "./settingsStore";

// One focused inference whose only job is the title (see `chatTitle.js`).
// Shared by the manual regenerate and the automatic naming after a chat's
// first answer.
async function requestTitle(model, messages) {
  let raw = "";
  await streamChat({
    model,
    messages: buildTitleMessages(messages),
    tools: [],
    think: false,
    onDone: (full) => {
      raw = full;
    },
  });
  return parseTitle(raw);
}

export const useSessionStore = create((set, get) => ({
  chatSessions: [],
  activeChatId: null,

  setSessionsFromDb: (sessions) => {
    // The pane's per-chat web search toggle is keyed by id, not held on the
    // session record, so hydrate it from the rows the DB just returned.
    sessions.forEach((sess) => {
      rememberWebSearch(sess.id, sess.webSearch);
      (sess.sideChats ?? []).forEach((sc) =>
        rememberWebSearch(sc.id, sc.webSearch),
      );
    });
    set({ chatSessions: sessions });
  },

  // Fetch messages for a session that was loaded with empty messages at startup.
  // Stores them in the session object so subsequent opens are instant.
  hydrateSession: async (sessionId) => {
    const data = await db.loadSessionMessages(sessionId);
    set((s) => ({
      chatSessions: s.chatSessions.map((sess) => {
        if (sess.id !== sessionId) return sess;
        // Merge fetched side chat messages into existing side chat stubs
        const sideChats = sess.sideChats.map((sc) => {
          const fresh = data.sideChats.find((f) => f.id === sc.id);
          return fresh ? { ...sc, messages: fresh.messages } : sc;
        });
        // Load each tab's messages into its own independent store
        sideChats.forEach((sc) => {
          getSideChatStore(sc.id)
            .getState()
            .loadMessages(sc.messages ?? [], sc.model ?? "minimax-m3:cloud");
        });
        const activeId = sess.activeSideChatId ?? sideChats[0]?.id ?? null;
        return {
          ...sess,
          messages: data.messages,
          sideChats,
          activeSideChatId: activeId,
        };
      }),
    }));
    return data;
  },
  setActiveChatId: (id) => set({ activeChatId: id }),

  // Bump a session's activity timestamp — call this when the user actually
  // does something (sends a message, adds a side chat). Just switching the
  // active chat is NOT activity and shouldn't reorder the recent list.
  bumpSessionActivity: (id) => {
    if (!id) return;
    const ts = Date.now();
    db.updateSessionActivity(id);
    set((s) => {
      const updatedSessions = s.chatSessions.map((sess) =>
        sess.id === id ? { ...sess, updated_at: ts } : sess,
      );
      return {
        chatSessions: [...updatedSessions].sort(
          (a, b) => (b.updated_at || 0) - (a.updated_at || 0),
        ),
      };
    });
  },

  addChatSession: (session) => {
    const ts = Date.now();
    const full = {
      ...session,
      sideChats: [],
      activeSideChatId: null,
      updated_at: ts,
    };
    set((s) => ({ chatSessions: [full, ...s.chatSessions] }));
    db.saveSession({
      id: session.id,
      title: session.title,
      model: session.model,
      // A brand-new chat's toggle was chosen before the row existed; write it
      // in the same INSERT rather than racing a separate update.
      webSearch: session.webSearch,
    });
    // Roots have their own column and their own command, so editing a title or
    // model can never clobber an attached project (see `set_project_roots`).
    if (session.projectRoots?.length) {
      db.setProjectRoots(session.id, session.projectRoots);
    }
  },

  // Attach/detach the Codebase mode project folder(s) for a session. The pane
  // keeps its own live copy for the pre-session case (see chatStore); this is
  // the persisted, session-level one that side chats inherit.
  setProjectRoots: (sessionId, roots) => {
    if (!sessionId) return;
    set((s) => ({
      chatSessions: s.chatSessions.map((c) =>
        c.id === sessionId ? { ...c, projectRoots: roots } : c,
      ),
    }));
    db.setProjectRoots(sessionId, roots);
  },

  // Regenerate a chat's title from its own conversation with a focused
  // one-shot model call. Otherwise a title is only the first message
  // truncated (see `useChatSession`). Rows loaded at startup are stubs, so a
  // missing message list is fetched — read only, not `hydrateSession`, which
  // would also push this background chat's side chats into their stores.
  regenerateTitle: async (id) => {
    const sess = get().chatSessions.find((c) => c.id === id);
    if (!sess) return false;
    let messages = sess.messages ?? [];
    if (messages.length === 0) {
      try {
        messages = (await db.loadSessionMessages(id)).messages ?? [];
      } catch {
        return false;
      }
    }
    const transcript = messages
      .filter(
        (m) =>
          (m.role === "user" || m.role === "assistant") &&
          typeof m.content === "string" &&
          m.content.trim(),
      )
      // The first message names the topic; later turns can drift onto a
      // tangent, which would then be the thing the title describes.
      .slice(0, 1)
      .map((m) => ({ role: m.role, content: m.content }));
    if (transcript.length === 0) return false;
    const model = sess.model || useSettingsStore.getState().defaultModel;
    if (!model) return false;
    try {
      const title = await requestTitle(model, transcript);
      if (!title) return false;
      get().updateChatSession(id, { title });
      return true;
    } catch {
      // Renaming is a convenience; a failed call leaves the old title alone.
      return false;
    }
  },

  // Name a chat from its opening message once its first answer lands. Called
  // from `useStreamingChat`'s onDone, fire-and-forget: a title never delays or
  // fails a reply. `sideChatId` scopes the rename to a side chat, which owns
  // its title; otherwise the main session is renamed.
  titleFromFirstMessage: async ({ sessionId, sideChatId, model, text }) => {
    const content = (text ?? "").trim();
    if (!sessionId || !content) return false;
    const modelName = model || useSettingsStore.getState().defaultModel;
    if (!modelName) return false;
    try {
      const title = await requestTitle(modelName, [
        { role: "user", content },
      ]);
      if (!title) return false;
      if (sideChatId) {
        get().updateSideChat(sessionId, sideChatId, { title });
      } else {
        get().updateChatSession(sessionId, { title });
      }
      return true;
    } catch {
      return false;
    }
  },

  updateChatSession: (id, updates) => {
    set((s) => ({
      chatSessions: s.chatSessions.map((c) =>
        c.id === id ? { ...c, ...updates } : c,
      ),
    }));
    if (updates.messages) {
      db.saveMessages(id, updates.messages);
      get().bumpSessionActivity(id);
    }
    if (updates.model || updates.title) {
      const session = get().chatSessions.find((c) => c.id === id);
      if (session)
        db.saveSession({
          id,
          title: updates.title ?? session.title,
          model: updates.model ?? session.model,
        });
    }
  },

  removeChatSession: (id) => {
    db.deleteSession(id);
    const sess = get().chatSessions.find((s) => s.id === id);
    if (sess) sess.sideChats.forEach((sc) => deleteSideChatStore(sc.id));
    set((s) => {
      const wasActive = s.activeChatId === id;
      return {
        chatSessions: s.chatSessions.filter((c) => c.id !== id),
        activeChatId: wasActive ? null : s.activeChatId,
      };
    });
  },

  // `parentSideChatId`, if given, marks this side chat as branched from
  // another side chat rather than the main session — its conversation
  // context (see SidePanel's contextStore wiring) comes from that parent
  // side chat instead of the main chat.
  addSideChat: (sessionId, model, parentSideChatId = null) => {
    // New side chats inherit the user's default model unless the caller
    // explicitly passes one (e.g. "add tab" copies the current tab's model).
    const finalModel =
      model ?? useSettingsStore.getState().defaultModel ?? "minimax-m3:cloud";
    const id = uuidv4();
    const tabStore = getSideChatStore(id);
    tabStore.getState().setModel(finalModel);
    // Bump focusNonce on the new tab so its input box auto-focuses.
    tabStore.getState().bumpFocus();
    // Persist before `set`: a state updater must stay pure, and these are two
    // row writes (the tab, then the session's active tab).
    const session = get().chatSessions.find((s) => s.id === sessionId);
    if (session) {
      db.upsertSideChat(
        sessionId,
        { id, model: finalModel, parentSideChatId },
        (session.sideChats || []).length,
      );
      db.setActiveSideChat(sessionId, id);
    }
    set((s) => ({
      chatSessions: s.chatSessions.map((sess) =>
        sess.id === sessionId
          ? {
              ...sess,
              sideChats: [
                ...(sess.sideChats || []),
                {
                  id,
                  model: finalModel,
                  messages: [],
                  title: null,
                  parentSideChatId,
                },
              ],
              activeSideChatId: id,
            }
          : sess,
      ),
    }));
    get().bumpSessionActivity(sessionId);
  },

  updateSideChat: (sessionId, sideChatId, updates) => {
    set((s) => ({
      chatSessions: s.chatSessions.map((sess) =>
        sess.id === sessionId
          ? {
              ...sess,
              sideChats: sess.sideChats.map((sc) =>
                sc.id === sideChatId ? { ...sc, ...updates } : sc,
              ),
            }
          : sess,
      ),
    }));
    if (updates.messages) {
      db.saveSideChatMessages(sideChatId, updates.messages);
      get().bumpSessionActivity(sessionId);
    }
    if (updates.title) db.setSideChatTitle(sideChatId, updates.title);
    if (updates.model)
      db.upsertSideChat(sessionId, { id: sideChatId, model: updates.model }, 0);
  },

  setActiveSideChatId: (sessionId, sideChatId) => {
    set((s) => ({
      chatSessions: s.chatSessions.map((sess) =>
        sess.id === sessionId
          ? { ...sess, activeSideChatId: sideChatId }
          : sess,
      ),
    }));
    db.setActiveSideChat(sessionId, sideChatId);
  },

  removeSideChat: (sessionId, sideChatId) => {
    db.deleteSideChat(sideChatId);
    deleteSideChatStore(sideChatId);
    let nextActiveId = null;
    set((s) => ({
      chatSessions: s.chatSessions.map((sess) => {
        if (sess.id !== sessionId) return sess;
        const deleted = sess.sideChats.find((sc) => sc.id === sideChatId);
        const remaining = sess.sideChats.filter((sc) => sc.id !== sideChatId);
        if (remaining.length === 0)
          return { ...sess, sideChats: [], activeSideChatId: null };
        const wasActive = sess.activeSideChatId === sideChatId;
        // Prefer the deleted tab's parent side chat (if it still exists);
        // otherwise fall back to the most recently created remaining tab —
        // not always the first one, which could be an unrelated old branch.
        const parentId = deleted?.parentSideChatId;
        const parentStillExists =
          parentId && remaining.some((sc) => sc.id === parentId);
        const fallbackId = parentStillExists
          ? parentId
          : remaining[remaining.length - 1].id;
        const newActive = wasActive ? fallbackId : sess.activeSideChatId;
        nextActiveId = newActive;
        return {
          ...sess,
          sideChats: remaining,
          activeSideChatId: newActive,
        };
      }),
    }));
    // Focus the newly-active tab's input when the deleted tab was active.
    if (nextActiveId && nextActiveId !== sideChatId)
      getSideChatStore(nextActiveId).getState().bumpFocus();
  },
}));
