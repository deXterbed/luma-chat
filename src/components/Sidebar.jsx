import { Fragment, useEffect, useRef, useState } from "react";
import {
  Check,
  Pencil,
  Plus,
  MessageSquare,
  RefreshCw,
  Search,
  Trash2,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import { useMainChat } from "../store/chatStore";
import { db } from "../lib/db";
import { useUiStore } from "../store/uiStore";
import { useSessionStore } from "../store/sessionStore";
import { useDragResize } from "../hooks/useDragResize";
import { groupSessionsByRecency } from "../lib/sessionGroups";
import styles from "./Sidebar.module.css";

export default function Sidebar() {
  const {
    chatSessions,
    activeChatId,
    setActiveChatId,
    removeChatSession,
    hydrateSession,
  } = useSessionStore();
  const { ollamaConnected, setSideChatOpen } = useUiStore();
  const clearMain = useMainChat((s) => s.clearMessages);
  const loadMessages = useMainChat((s) => s.loadMessages);
  const [query, setQuery] = useState("");

  const trimmedQuery = query.trim().toLowerCase();
  const filteredSessions = trimmedQuery
    ? chatSessions.filter((session) =>
        (session.title ?? "").toLowerCase().includes(trimmedQuery)
      )
    : chatSessions;
  const sessionGroups = groupSessionsByRecency(filteredSessions);

  const { width: sidebarWidth, onMouseDown } = useDragResize({
    initial: 220,
    min: 180,
    max: 400,
  });

  const handleNewChat = () => {
    clearMain();
    setActiveChatId(null);
    setSideChatOpen(false);
  };

  const handleLoadSession = async (session) => {
    setActiveChatId(session.id);
    // The session's attached folder(s) come along with its messages — a chat
    // opened here that has none must not keep the previous session's project.
    const roots = session.projectRoots ?? [];
    if (session.messages.length > 0) {
      loadMessages(session.messages, session.model, roots);
    } else {
      const data = await hydrateSession(session.id);
      loadMessages(data.messages, session.model, roots);
    }
    // Focus the main input on chat switch (loadMessages bumps chatNonce but
    // not focusNonce; bumping here keeps boot hydration — which calls
    // loadMessages directly — from stealing focus on app start).
    useMainChat.getState().bumpFocus();
  };

  const handleDeleteSession = (session, e) => {
    e.stopPropagation();
    const wasActive = activeChatId === session.id;
    removeChatSession(session.id);
    if (wasActive) {
      clearMain();
    }
  };

  return (
    <div
      className={styles.sidebar}
      style={{
        width: `${sidebarWidth}px`,
        minWidth: "180px",
        maxWidth: "400px",
      }}
    >
      <div className={styles.newChatArea}>
        <button onClick={handleNewChat} className={styles.newChatBtn}>
          <Plus size={13} />
          New Chat
        </button>
      </div>

      <div className={styles.searchArea}>
        <Search size={12} className={styles.searchIcon} />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setQuery("");
          }}
          placeholder="Search chats..."
          aria-label="Search chats"
          className={styles.searchInput}
        />
        {query && (
          <button
            onClick={() => setQuery("")}
            aria-label="Clear search"
            title="Clear search"
            className={styles.searchClear}
          >
            <X size={11} />
          </button>
        )}
      </div>

      <div className={styles.chatList}>
        {chatSessions.length === 0 && (
          <div className={styles.emptyHint}>
            No chats yet. Start a conversation.
          </div>
        )}

        {chatSessions.length > 0 && filteredSessions.length === 0 && (
          <div className={styles.emptyHint}>No chats match your search.</div>
        )}

        {sessionGroups.map((group) => (
          <Fragment key={group.key}>
            <div className={styles.sectionLabel}>{group.label}</div>
            {group.sessions.map((session) => (
              <SessionRow
                key={session.id}
                session={session}
                isActive={activeChatId === session.id}
                onLoad={() => handleLoadSession(session)}
                onDelete={(e) => handleDeleteSession(session, e)}
              />
            ))}
          </Fragment>
        ))}
      </div>

      <div
        className={`${styles.statusBar} ${ollamaConnected ? styles.statusBarOnline : styles.statusBarOffline}`}
      >
        {/* Both the icon and the label take their colour from the row's
            `color`, which the status classes set from the theme tokens. */}
        {ollamaConnected ? <Wifi size={11} /> : <WifiOff size={11} />}
        <span className={styles.statusText}>
          {ollamaConnected ? "Ollama connected" : "Ollama offline"}
        </span>
      </div>

      <div onMouseDown={onMouseDown} className={styles.resizeHandle} />
    </div>
  );
}

function SessionRow({ session, isActive, onLoad, onDelete }) {
  const [hovered, setHovered] = useState(false);
  const [titleHovered, setTitleHovered] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [regenerating, setRegenerating] = useState(false);
  // State is async, so the Enter-then-blur handoff has to be guarded on a ref
  // or the same rename commits twice.
  const editingRef = useRef(false);
  const titleRef = useRef(null);
  const tooltipRef = useRef(null);

  const updateChatSession = useSessionStore((s) => s.updateChatSession);
  const regenerateTitle = useSessionStore((s) => s.regenerateTitle);

  useEffect(() => {
    if (!confirming) return;
    const id = setTimeout(() => setConfirming(false), 3000);
    return () => clearTimeout(id);
  }, [confirming]);

  const handleTrashClick = (e) => {
    e.stopPropagation();
    setConfirming(true);
  };

  const handleCancel = (e) => {
    e.stopPropagation();
    setConfirming(false);
  };

  const startEdit = (e) => {
    e.stopPropagation();
    editingRef.current = true;
    setDraft(session.title ?? "");
    setEditing(true);
  };

  const finishEdit = (save) => {
    if (!editingRef.current) return;
    editingRef.current = false;
    const title = draft.trim();
    if (save && title && title !== session.title) {
      updateChatSession(session.id, { title });
    }
    setEditing(false);
  };

  const handleRegenerate = async (e) => {
    e.stopPropagation();
    if (regenerating) return;
    setRegenerating(true);
    try {
      await regenerateTitle(session.id);
    } finally {
      setRegenerating(false);
    }
  };

  const rowClass = [
    styles.row,
    isActive && styles.rowActive,
    confirming && styles.rowConfirming,
  ]
    .filter(Boolean)
    .join(" ");

  // Position tooltip when it's shown
  useEffect(() => {
    if (titleHovered && titleRef.current && tooltipRef.current) {
      const rect = titleRef.current.getBoundingClientRect();
      tooltipRef.current.style.left = `${rect.left}px`;
      tooltipRef.current.style.top = `${rect.top}px`;
    }
  }, [titleHovered]);

  return (
    <div
      onClick={onLoad}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => {
        setHovered(false);
        setConfirming(false);
        setTitleHovered(false);
      }}
      className={rowClass}
    >
      {confirming ? (
        <>
          <span className={styles.confirmLabel}>Delete?</span>
          <button
            onClick={(e) => {
              e.stopPropagation();
              onDelete(e);
            }}
            aria-label="Confirm delete"
            title="Confirm delete"
            className={`${styles.confirmBtn} ${styles.confirmBtnDanger}`}
          >
            <Check size={12} />
          </button>
          <button
            onClick={handleCancel}
            aria-label="Cancel delete"
            title="Cancel"
            className={`${styles.confirmBtn} ${styles.confirmBtnCancel}`}
          >
            <X size={12} />
          </button>
        </>
      ) : (
        <>
          <MessageSquare size={12} style={{ flexShrink: 0, opacity: 0.6 }} />
          {editing ? (
            <input
              type="text"
              value={draft}
              autoFocus
              maxLength={120}
              aria-label="Chat title"
              className={styles.titleInput}
              onChange={(e) => setDraft(e.target.value)}
              onClick={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onBlur={() => finishEdit(true)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  finishEdit(true);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  finishEdit(false);
                }
              }}
            />
          ) : (
            <span
              className={styles.rowTitle}
              ref={titleRef}
              onMouseEnter={(e) => {
                // Check if text is truncated
                if (
                  titleRef.current &&
                  titleRef.current.scrollWidth > titleRef.current.clientWidth
                ) {
                  setTitleHovered(true);
                }
              }}
              onMouseLeave={() => setTitleHovered(false)}
            >
              {session.title}
            </span>
          )}
          {!editing && (
            <>
              <button
                onClick={handleRegenerate}
                disabled={regenerating}
                aria-label="Regenerate title"
                title="Regenerate title"
                className={`${styles.rowBtn} ${hovered || regenerating ? styles.rowBtnVisible : ""}`}
              >
                <RefreshCw
                  size={11}
                  className={regenerating ? styles.rowBtnSpinning : ""}
                />
              </button>
              <button
                onClick={startEdit}
                aria-label="Rename chat"
                title="Rename chat"
                className={`${styles.rowBtn} ${hovered ? styles.rowBtnVisible : ""}`}
              >
                <Pencil size={11} />
              </button>
              <button
                onClick={handleTrashClick}
                aria-label={`Delete ${session.title}`}
                title="Delete chat"
                className={`${styles.rowBtn} ${styles.rowBtnDanger} ${hovered ? styles.rowBtnVisible : ""}`}
              >
                <Trash2 size={11} />
              </button>
            </>
          )}
        </>
      )}
      {titleHovered && !editing && (
        <div ref={tooltipRef} className={styles.rowTitleTooltip}>
          {session.title}
        </div>
      )}
    </div>
  );
}
