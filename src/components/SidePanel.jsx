import { useEffect, useState } from "react";
import ChatPane from "./ChatPane";
import { useSessionStore } from "../store/sessionStore";
import { useMainChat, getSideChatStore } from "../store/chatStore";
import { useDragResize } from "../hooks/useDragResize";
import { buildSideChatTree, buildTabRows } from "../lib/sideChatTree";
import styles from "./SidePanel.module.css";

function TabButton({ sc, label, parentLabel, isActive, onClick }) {
  const isStreaming = getSideChatStore(sc.id)((s) => s.isStreaming);
  const firstQuestion = getSideChatStore(sc.id)((s) =>
    s.messages.find((m) => m.role === "user")?.content,
  );
  const tooltip = firstQuestion
    ? firstQuestion.length > 200
      ? `${firstQuestion.slice(0, 200)}…`
      : firstQuestion
    : parentLabel
      ? `Branched from ${parentLabel}`
      : undefined;
  return (
    <button
      onClick={onClick}
      title={tooltip}
      className={`${styles.tab} ${isActive ? styles.tabActive : ""}`}
    >
      {label}
      {isStreaming && <span className={styles.streamingDot} />}
    </button>
  );
}


export default function SidePanel() {
  const { chatSessions, activeChatId, addSideChat, setActiveSideChatId } =
    useSessionStore();
  const mainChatHasMessages = useMainChat((s) => s.messages.length > 0);

  const currentSession =
    chatSessions.find((s) => s.id === activeChatId) ?? null;
  const sessionSideChats = currentSession?.sideChats ?? [];
  const activeSideChatId = currentSession?.activeSideChatId ?? null;
  const {
    ordered: orderedSideChats,
    labels: sideChatLabels,
    childrenByParent,
  } = buildSideChatTree(sessionSideChats);
  const tabRows = buildTabRows(
    childrenByParent,
    sessionSideChats,
    activeSideChatId,
  );

  const { width: sideWidth, onMouseDown } = useDragResize({
    initial: 600,
    min: 320,
    max: 800,
    invert: true,
  });

  // On session switch: seed each tab's store from sessionStore (persisted messages).
  // New tabs get an auto-created empty store on first getSideChatStore(id) call.
  useEffect(() => {
    if (!activeChatId) return;
    const sess = useSessionStore
      .getState()
      .chatSessions.find((s) => s.id === activeChatId);
    if (!sess) return;
    const sideChats = sess.sideChats ?? [];
    if (sideChats.length === 0) {
      addSideChat(activeChatId, useMainChat.getState().model || undefined);
    } else {
      sideChats.forEach((sc) => {
        const tabStore = getSideChatStore(sc.id);
        if (!tabStore.getState().isStreaming)
          tabStore
            .getState()
            .loadMessages(sc.messages ?? [], sc.model ?? "minimax-m3:cloud");
      });
      if (!sess.activeSideChatId)
        setActiveSideChatId(activeChatId, sideChats[0].id);
    }
  }, [activeChatId]);

  const handleAddTab = () => {
    if (!activeChatId) return;
    // If a tab is active, match its model; otherwise let addSideChat
    // fall back to the user's default model from settings.
    const model = activeSideChatId
      ? getSideChatStore(activeSideChatId).getState().model
      : useMainChat.getState().model || undefined;
    addSideChat(activeChatId, model);
  };

  const handleSwitchTab = (id) => {
    if (id === activeSideChatId) return;
    setActiveSideChatId(activeChatId, id);
    // Focus the newly-active tab's input. Done here (not in setActiveSideChatId)
    // so main-session switching — which sets a side chat active in the
    // [activeChatId] effect below — doesn't steal focus from the main input.
    getSideChatStore(id).getState().bumpFocus();
  };

  // Branch a new side chat off of an existing one — the new tab's context
  // (see contextStore below) comes from the parent side chat, not the main chat.
  const handleBranchTab = (parentSideChatId) => {
    if (!activeChatId) return;
    const model = getSideChatStore(parentSideChatId).getState().model;
    addSideChat(activeChatId, model, parentSideChatId);
  };

  return (
    <>
      <div onMouseDown={onMouseDown} className={styles.handle} />

      <div
        className={styles.panel}
        style={{
          width: `${sideWidth}px`,
          minWidth: "320px",
          maxWidth: "800px",
        }}
      >
        <div className={styles.tabBar}>
          {tabRows.map((row, depth) => (
            <div
              key={depth}
              className={styles.tabRow}
              style={{ paddingLeft: `${depth * 20}px` }}
            >
              {row.map((sc) => (
                <TabButton
                  key={sc.id}
                  sc={sc}
                  label={sideChatLabels[sc.id]}
                  parentLabel={
                    sc.parentSideChatId
                      ? sideChatLabels[sc.parentSideChatId]
                      : null
                  }
                  isActive={sc.id === activeSideChatId}
                  onClick={() => handleSwitchTab(sc.id)}
                />
              ))}
              {depth === 0 && mainChatHasMessages && (
                <button
                  onClick={handleAddTab}
                  className={styles.addTabBtn}
                  title="New side chat"
                >
                  +
                </button>
              )}
            </div>
          ))}
        </div>

        <div className={styles.paneContent}>
          {orderedSideChats.map((sc) => (
            <div
              key={sc.id}
              className={`${styles.tabPane} ${sc.id === activeSideChatId ? styles.tabPaneActive : ""}`}
            >
              <ChatPane
                store={getSideChatStore(sc.id)}
                contextStore={
                  sc.parentSideChatId
                    ? getSideChatStore(sc.parentSideChatId)
                    : useMainChat
                }
                isSideChat={true}
                isActive={sc.id === activeSideChatId}
                sideChatId={sc.id}
                sessionId={activeChatId}
                onBranch={() => handleBranchTab(sc.id)}
                placeholder="Side questions…"
                label="Side Chat"
                compact={true}
              />
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
