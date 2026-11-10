import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";

vi.mock("../hooks/useDragResize", () => ({
  useDragResize: () => ({ width: 220, onMouseDown: () => {} }),
}));

const { streamChatMock } = vi.hoisted(() => ({ streamChatMock: vi.fn() }));
vi.mock("../lib/ollama", () => ({ streamChat: streamChatMock }));

import Sidebar from "./Sidebar";
import { useSessionStore } from "../store/sessionStore";
import { useUiStore } from "../store/uiStore";

const sessions = [
  { id: "s1", title: "Alpha project", model: "m", messages: [] },
  { id: "s2", title: "Beta notes", model: "m", messages: [] },
];

const searchInput = () => screen.getByLabelText("Search chats");

describe("Sidebar search", () => {
  beforeEach(() => {
    useSessionStore.setState({ chatSessions: sessions, activeChatId: null });
  });

  it("filters the chat list by title", () => {
    render(<Sidebar />);
    expect(screen.getByText("Alpha project")).toBeInTheDocument();
    expect(screen.getByText("Beta notes")).toBeInTheDocument();

    fireEvent.change(searchInput(), { target: { value: "alpha" } });

    expect(screen.getByText("Alpha project")).toBeInTheDocument();
    expect(screen.queryByText("Beta notes")).not.toBeInTheDocument();
  });

  it("matches case-insensitively", () => {
    render(<Sidebar />);
    fireEvent.change(searchInput(), { target: { value: "BETA" } });

    expect(screen.getByText("Beta notes")).toBeInTheDocument();
    expect(screen.queryByText("Alpha project")).not.toBeInTheDocument();
  });

  it("shows a hint when nothing matches", () => {
    render(<Sidebar />);
    fireEvent.change(searchInput(), { target: { value: "gamma" } });

    expect(screen.getByText("No chats match your search.")).toBeInTheDocument();
  });

  it("clears the query and restores every chat", () => {
    render(<Sidebar />);
    fireEvent.change(searchInput(), { target: { value: "alpha" } });
    fireEvent.click(screen.getByLabelText("Clear search"));

    expect(searchInput().value).toBe("");
    expect(screen.getByText("Beta notes")).toBeInTheDocument();
  });

  it("groups chats by recency", () => {
    const monthAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
    useSessionStore.setState({
      chatSessions: [
        { ...sessions[0], updated_at: Date.now() },
        { ...sessions[1], updated_at: monthAgo },
      ],
    });
    render(<Sidebar />);

    expect(screen.getByText("Recent")).toBeInTheDocument();
    expect(screen.getByText("Older")).toBeInTheDocument();
  });
});

// The status bar's colour comes from the theme tokens in index.css, which
// differ between light and dark. So the row has to follow `ollamaConnected`
// through a class rather than a hardcoded hex — the colours themselves are
// CSS, but the wiring is what a regression would break.
describe("Sidebar Ollama status", () => {
  beforeEach(() => {
    useSessionStore.setState({ chatSessions: sessions, activeChatId: null });
  });

  const statusRow = () =>
    screen.getByText(/Ollama (connected|offline)/).parentElement;

  it("shows the online state when Ollama is reachable", () => {
    useUiStore.setState({ ollamaConnected: true });
    render(<Sidebar />);

    expect(screen.getByText("Ollama connected")).toBeInTheDocument();
    expect(statusRow().className).toMatch(/statusBarOnline/);
  });

  it("shows the offline state when it isn't", () => {
    useUiStore.setState({ ollamaConnected: false });
    render(<Sidebar />);

    expect(screen.getByText("Ollama offline")).toBeInTheDocument();
    expect(statusRow().className).toMatch(/statusBarOffline/);
  });
});

// A chat's title used to be whatever the first message happened to say. The
// row now offers a rename (inline) and a regenerate (a focused model call over
// the conversation) — both persist through the same `updateChatSession` path.
describe("Sidebar title actions", () => {
  beforeEach(() => {
    streamChatMock.mockReset();
    invoke.mockResolvedValue(undefined);
    useSessionStore.setState({ chatSessions: sessions, activeChatId: null });
  });

  it("renames a chat from the row's edit button", async () => {
    render(<Sidebar />);
    fireEvent.click(screen.getAllByTitle("Rename chat")[0]);

    const input = screen.getByLabelText("Chat title");
    fireEvent.change(input, { target: { value: "Renamed chat" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(useSessionStore.getState().chatSessions[0].title).toBe(
      "Renamed chat",
    );
    // db.js loads the Tauri invoke lazily, so the write lands a tick later.
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("save_session", {
        id: "s1",
        title: "Renamed chat",
        model: "m",
        webSearch: null,
      }),
    );
  });

  it("cancels a rename on Escape", () => {
    render(<Sidebar />);
    fireEvent.click(screen.getAllByTitle("Rename chat")[0]);

    const input = screen.getByLabelText("Chat title");
    fireEvent.change(input, { target: { value: "Nope" } });
    fireEvent.keyDown(input, { key: "Escape" });

    expect(screen.getByText("Alpha project")).toBeInTheDocument();
    expect(useSessionStore.getState().chatSessions[0].title).toBe(
      "Alpha project",
    );
  });

  it("regenerates a chat's title from its conversation", async () => {
    streamChatMock.mockImplementation(async ({ onDone }) => onDone("Fresh Title"));
    useSessionStore.setState({
      chatSessions: [
        {
          ...sessions[0],
          messages: [{ id: "m1", role: "user", content: "hello" }],
        },
        sessions[1],
      ],
      activeChatId: null,
    });
    render(<Sidebar />);

    fireEvent.click(screen.getAllByTitle("Regenerate title")[0]);

    await waitFor(() =>
      expect(useSessionStore.getState().chatSessions[0].title).toBe(
        "Fresh Title",
      ),
    );
    expect(screen.getByText("Fresh Title")).toBeInTheDocument();
  });
});
