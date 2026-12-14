import { describe, it, expect, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useCommandPalette } from "./useCommandPalette";

// `matchCommands("/")` returns /layman then /summarise.
function mount(initial) {
  const send = vi.fn();
  const setInput = vi.fn();
  const view = renderHook(
    (props) => useCommandPalette({ ...props, send, setInput }),
    { initialProps: initial },
  );
  return { ...view, send, setInput };
}

const key = (name) => ({ key: name, preventDefault: vi.fn() });

describe("useCommandPalette", () => {
  it("stays closed for ordinary text", () => {
    const { result } = mount({ input: "hello", isStreaming: false });

    expect(result.current.open).toBe(false);
    expect(result.current.matches).toEqual([]);
  });

  it("opens on a bare slash token", () => {
    const { result } = mount({ input: "/", isStreaming: false });

    expect(result.current.open).toBe(true);
    expect(result.current.matches.map((c) => c.name)).toEqual([
      "/layman",
      "/summarise",
    ]);
  });

  it("steps out of the way once the input has whitespace", () => {
    const { result } = mount({ input: "/summarise now", isStreaming: false });

    expect(result.current.open).toBe(false);
  });

  it("stays closed while a reply is streaming", () => {
    const { result } = mount({ input: "/", isStreaming: true });

    expect(result.current.open).toBe(false);
  });

  it("Escape dismisses the palette until the input changes", () => {
    const { result, rerender } = mount({ input: "/", isStreaming: false });

    act(() => result.current.handleKeyDown(key("Escape")));
    expect(result.current.open).toBe(false);

    // A re-render alone does not reopen it.
    rerender({ input: "/", isStreaming: false });
    expect(result.current.open).toBe(false);

    // The next keystroke does.
    rerender({ input: "/s", isStreaming: false });
    expect(result.current.open).toBe(true);
  });

  it("ArrowDown moves the highlight and wraps", () => {
    const { result } = mount({ input: "/", isStreaming: false });

    expect(result.current.activeIndex).toBe(0);
    act(() => result.current.handleKeyDown(key("ArrowDown")));
    expect(result.current.activeIndex).toBe(1);
    act(() => result.current.handleKeyDown(key("ArrowDown")));
    expect(result.current.activeIndex).toBe(0);
  });

  it("ArrowUp wraps backwards", () => {
    const { result } = mount({ input: "/", isStreaming: false });

    act(() => result.current.handleKeyDown(key("ArrowUp")));

    expect(result.current.activeIndex).toBe(1);
  });

  it("clamps the highlight when only one command matches", () => {
    const { result } = mount({ input: "/layman", isStreaming: false });

    act(() => result.current.handleKeyDown(key("ArrowDown")));

    expect(result.current.activeIndex).toBe(0);
  });

  it("Tab completes in place with a trailing space and does not send", () => {
    const { result, send, setInput } = mount({
      input: "/lay",
      isStreaming: false,
    });

    const event = key("Tab");
    act(() => result.current.handleKeyDown(event));

    expect(setInput).toHaveBeenCalledWith("/layman ");
    expect(send).not.toHaveBeenCalled();
    expect(event.preventDefault).toHaveBeenCalled();
  });

  it("Enter sends the highlighted command", () => {
    const { result, send } = mount({ input: "/sum", isStreaming: false });

    act(() => result.current.handleKeyDown(key("Enter")));

    expect(send).toHaveBeenCalledWith("/summarise");
  });

  it("leaves keys it does not own to the composer", () => {
    const { result } = mount({ input: "/", isStreaming: false });
    const event = key("a");

    let handled;
    act(() => {
      handled = result.current.handleKeyDown(event);
    });

    expect(handled).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
  });
});
