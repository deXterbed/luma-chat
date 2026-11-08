import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";

// A stand-in for the real `streamChat` that never settles on its own. It
// records the options it was given so a test can hold a run open, replace the
// pane underneath it, and then do either of the two things the real stream can
// do on its way out: reject with the `Error("aborted")` that ollama.js throws
// when the signal fires, or finish normally via `onDone`.
const { streamChatMock, lastRun } = vi.hoisted(() => ({
  streamChatMock: vi.fn(),
  lastRun: { signal: null, onDone: null },
}));

vi.mock("../lib/ollama", async (importOriginal) => ({
  ...(await importOriginal()),
  streamChat: streamChatMock,
}));

import { useStreamingChat } from "./useStreamingChat";
import { useMainChat } from "../store/chatStore";
import { useSessionStore } from "../store/sessionStore";
import { useSettingsStore } from "../store/settingsStore";
import { db } from "../lib/db";

// Switching sessions (or starting a new chat) while a run is in flight used to
// leave the run alive with nothing on screen that it belonged to. Rust kept
// draining Ollama, and the run's save path read `store.getState().messages` at
// save time — the *new* session's messages — while writing them to the session
// id captured at send time. `sync_messages` upserts by id and deletes ids that
// are absent, so the switch replaced A's stored conversation with B's, or with
// nothing at all when the empty message list hit the delete branch.
describe("attached text files", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(db, "saveMessages").mockResolvedValue(undefined);
    vi.spyOn(db, "saveSession").mockResolvedValue(undefined);
    vi.spyOn(db, "updateSessionActivity").mockResolvedValue(undefined);
    streamChatMock.mockReset();
    lastRun.signal = null;
    lastRun.onDone = null;
    streamChatMock.mockImplementation(
      ({ signal, onDone }) =>
        new Promise((_resolve, reject) => {
          lastRun.signal = signal;
          lastRun.onDone = onDone;
          signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    useMainChat.getState().loadMessages([], "", []);
    useSessionStore.setState({
      activeChatId: "A",
      chatSessions: [
        {
          id: "A",
          title: "A",
          model: "test-model",
          messages: [{ id: "a1", role: "user", content: "earlier" }],
          sideChats: [],
          activeSideChatId: null,
          updated_at: 1,
        },
      ],
    });
    useMainChat
      .getState()
      .loadMessages([{ id: "a1", role: "user", content: "earlier" }], "test-model", []);
  });

  it("sends the file's text with the message the model receives", async () => {
    const { result } = renderHook(() =>
      useStreamingChat({
        store: useMainChat,
        sessionId: "A",
        webSearchEnabled: false,
        thinkingEnabled: false,
      }),
    );

    await act(async () => {
      result.current.handleSend("here", [], [
        { name: "notes.md", content: "# Hi" },
      ]);
    });

    const { messages } = streamChatMock.mock.calls[0][0];
    const lastUser = messages.filter((m) => m.role === "user").at(-1);
    expect(lastUser.content).toContain("here");
    expect(lastUser.content).toContain("--- notes.md ---\n# Hi");
  });
});

// A chat names itself once, after its first answer. Two separate inferences
// ride on the completion (follow-up chips and the title), so these tests pick
// the title call out by its prompt rather than by call order.
describe("automatic titles", () => {
  let answerOnDone = null;

  const titleCalls = () =>
    streamChatMock.mock.calls.filter(([opts]) =>
      opts.messages?.[0]?.content?.includes("You name chat conversations"),
    );

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(db, "saveMessages").mockResolvedValue(undefined);
    vi.spyOn(db, "saveSession").mockResolvedValue(undefined);
    vi.spyOn(db, "updateSessionActivity").mockResolvedValue(undefined);
    useSettingsStore.setState({ defaultModel: "test-model" });
    streamChatMock.mockReset();
    answerOnDone = null;
    streamChatMock.mockImplementation(({ signal, onDone }) => {
      // Hold the answer open; anything fired after it (chips, title) resolves
      // immediately so the test can observe the write.
      if (!answerOnDone) {
        answerOnDone = onDone;
        return new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("aborted")));
        });
      }
      onDone("Generated Title");
      return Promise.resolve();
    });
    useMainChat.getState().loadMessages([], "", []);
    useSessionStore.setState({ activeChatId: null, chatSessions: [] });
  });

  it("names a new chat from its first message after the answer lands", async () => {
    const { result } = renderHook(() =>
      useStreamingChat({
        store: useMainChat,
        sessionId: null,
        webSearchEnabled: false,
        thinkingEnabled: false,
      }),
    );

    await act(async () => {
      result.current.handleSend("what is rag");
    });
    await act(async () => {
      answerOnDone("an answer");
    });

    await waitFor(() =>
      expect(useSessionStore.getState().chatSessions[0]?.title).toBe(
        "Generated Title",
      ),
    );
    expect(titleCalls()).toHaveLength(1);
    expect(titleCalls()[0][0].messages[1].content).toContain("what is rag");
  });

  it("does not re-title a chat that already had messages", async () => {
    useSessionStore.setState({
      activeChatId: "A",
      chatSessions: [
        {
          id: "A",
          title: "Existing",
          model: "test-model",
          messages: [{ id: "a1", role: "user", content: "earlier" }],
          sideChats: [],
          updated_at: 1,
        },
      ],
    });
    useMainChat
      .getState()
      .loadMessages(
        [{ id: "a1", role: "user", content: "earlier" }],
        "test-model",
        [],
      );

    const { result } = renderHook(() =>
      useStreamingChat({
        store: useMainChat,
        sessionId: "A",
        webSearchEnabled: false,
        thinkingEnabled: false,
      }),
    );

    await act(async () => {
      result.current.handleSend("a follow up");
    });
    await act(async () => {
      answerOnDone("an answer");
    });

    expect(titleCalls()).toHaveLength(0);
    expect(useSessionStore.getState().chatSessions[0].title).toBe("Existing");
  });
});

describe("replacing the pane while a run is in flight", () => {
  const messageA = { id: "a1", role: "user", content: "A's earlier question" };
  const messageB = { id: "b1", role: "user", content: "B's own question" };

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(db, "saveMessages").mockResolvedValue(undefined);
    vi.spyOn(db, "saveSession").mockResolvedValue(undefined);
    vi.spyOn(db, "updateSessionActivity").mockResolvedValue(undefined);
    streamChatMock.mockReset();
    lastRun.signal = null;
    lastRun.onDone = null;
    streamChatMock.mockImplementation(
      ({ signal, onDone }) =>
        new Promise((_resolve, reject) => {
          lastRun.signal = signal;
          lastRun.onDone = onDone;
          signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    // `useMainChat` is a module singleton — start each test from a known slate.
    // `loadMessages` also clears any controller a previous test left behind.
    useMainChat.getState().loadMessages([], "", []);
    useSessionStore.setState({
      activeChatId: "A",
      chatSessions: [
        {
          id: "A",
          title: "A",
          model: "test-model",
          messages: [messageA],
          sideChats: [],
          activeSideChatId: null,
          updated_at: 1,
        },
      ],
    });
    useMainChat.getState().loadMessages([messageA], "test-model", []);
  });

  const pane = () =>
    renderHook(() =>
      useStreamingChat({
        store: useMainChat,
        sessionId: "A",
        webSearchEnabled: false,
        thinkingEnabled: false,
      }),
    );

  const startRun = (result) =>
    act(async () => {
      result.current.handleSend("start a long answer");
    });

  const storedMessagesForA = () =>
    useSessionStore.getState().chatSessions.find((s) => s.id === "A").messages;

  it("stops the run and writes nothing into the session it was started for", async () => {
    const { result } = pane();
    await startRun(result);

    // The send-time save is legitimate: it persists the user's own message.
    expect(db.saveMessages).toHaveBeenCalledWith("A", expect.any(Array));
    expect(lastRun.signal.aborted).toBe(false);

    db.saveMessages.mockClear();
    await act(async () => {
      useSessionStore.getState().setActiveChatId("B");
      useMainChat.getState().loadMessages([messageB], "test-model", []);
    });

    // Nothing is left to write to, so the run is aborted rather than left
    // draining Ollama in the background.
    expect(lastRun.signal.aborted).toBe(true);

    // A completion that was already in flight when the user moved on must not
    // be able to write the new session's messages into A.
    await act(async () => {
      lastRun.onDone("an answer that started before the switch");
    });

    expect(db.saveMessages).not.toHaveBeenCalled();
    // A keeps its own conversation: its earlier question, plus the message the
    // user sent into it. B's question must never appear here.
    expect(storedMessagesForA().map((m) => m.content)).toEqual([
      "A's earlier question",
      "start a long answer",
    ]);
  });

  it("writes nothing when New Chat replaces the pane", async () => {
    const { result } = pane();
    await startRun(result);

    db.saveMessages.mockClear();
    await act(async () => {
      useSessionStore.getState().setActiveChatId(null);
      useMainChat.getState().clearMessages();
    });

    expect(lastRun.signal.aborted).toBe(true);
    await act(async () => {
      lastRun.onDone("an answer that started before the switch");
    });

    // The old message list is gone, so this is the branch that erased A's row
    // outright rather than overwriting it.
    expect(db.saveMessages).not.toHaveBeenCalled();
    expect(storedMessagesForA().map((m) => m.content)).toEqual([
      "A's earlier question",
      "start a long answer",
    ]);
    // The new chat's composer must not be stuck on the aborted run's flag:
    // that run now returns early, so nothing else will ever clear it.
    expect(useMainChat.getState().isStreaming).toBe(false);
  });
});
