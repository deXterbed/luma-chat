import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

const { loadProjectFiles } = vi.hoisted(() => ({ loadProjectFiles: vi.fn() }));

vi.mock("../lib/projectFiles", async (importOriginal) => ({
  ...(await importOriginal()),
  loadProjectFiles,
}));

import { useMentionAutocomplete } from "./useMentionAutocomplete";

const FILES = ["src/App.jsx", "src/main.jsx", "README.md"];
let frames;

const runFrames = () => {
  const due = frames;
  frames = [];
  due.forEach((callback) => callback());
};

const key = (name) => ({ key: name, preventDefault: vi.fn() });

beforeEach(() => {
  frames = [];
  loadProjectFiles.mockReset();
  loadProjectFiles.mockResolvedValue(FILES);
  vi.stubGlobal("requestAnimationFrame", (callback) => {
    frames.push(callback);
    return frames.length;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function mount(initial, textarea = { current: null }) {
  const setInput = vi.fn();
  const view = renderHook(
    (props) =>
      useMentionAutocomplete({ ...props, setInput, textareaRef: textarea }),
    { initialProps: initial },
  );
  return { ...view, setInput };
}

const codebaseProps = { input: "x @ma", codebase: true, projectRoots: ["/p"] };

// The file index loads in an effect, so every test starts by letting it land.
const settle = async () => {
  await act(async () => {});
};

describe("useMentionAutocomplete", () => {
  it("stays closed outside codebase mode", async () => {
    const { result } = mount({ input: "@ma", codebase: false, projectRoots: [] });
    await settle();

    act(() => result.current.sync("@ma", 3));

    expect(result.current.open).toBe(false);
    expect(loadProjectFiles).not.toHaveBeenCalled();
  });

  it("opens with the matching files once the index loads", async () => {
    const { result } = mount(codebaseProps);
    await settle();

    act(() => result.current.sync("x @ma", 5));

    expect(result.current.open).toBe(true);
    expect(result.current.matches).toEqual(["src/main.jsx"]);
  });

  it("closes when the caret leaves the token", async () => {
    const { result } = mount(codebaseProps);
    await settle();

    act(() => result.current.sync("x @ma hi", 8));

    expect(result.current.open).toBe(false);
  });

  it("Escape dismisses that token until the caret moves elsewhere", async () => {
    const { result } = mount(codebaseProps);
    await settle();

    act(() => result.current.sync("x @ma", 5));
    act(() => result.current.handleKeyDown(key("Escape")));
    expect(result.current.open).toBe(false);

    // Same token, still dismissed.
    act(() => result.current.sync("x @ma", 5));
    expect(result.current.open).toBe(false);

    // A different token at a different position reopens it.
    act(() => result.current.sync("xyz @ma", 7));
    expect(result.current.open).toBe(true);
  });

  it("Tab picks the highlighted file and leaves the caret after it", async () => {
    const textarea = {
      current: { focus: vi.fn(), selectionStart: 0, selectionEnd: 0 },
    };
    const { result, setInput } = mount(codebaseProps, textarea);
    await settle();
    act(() => result.current.sync("x @ma", 5));

    act(() => result.current.handleKeyDown(key("Tab")));

    expect(setInput).toHaveBeenCalledWith("x @src/main.jsx ");
    expect(result.current.open).toBe(false);

    act(() => runFrames());
    expect(textarea.current.focus).toHaveBeenCalled();
    expect(textarea.current.selectionStart).toBe("x @src/main.jsx ".length);
  });

  it("does not own Enter when nothing matches", async () => {
    const { result, setInput } = mount({ ...codebaseProps, input: "x @zz" });
    await settle();
    act(() => result.current.sync("x @zz", 5));

    let handled;
    act(() => {
      handled = result.current.handleKeyDown(key("Enter"));
    });

    expect(handled).toBe(false);
    expect(setInput).not.toHaveBeenCalled();
  });

  it("resyncs from the textarea's own value and caret", async () => {
    const textarea = {
      current: { value: "x @ma", selectionStart: 5, selectionEnd: 5 },
    };
    const { result } = mount(codebaseProps, textarea);
    await settle();

    act(() => result.current.resync());

    expect(result.current.open).toBe(true);
  });
});
