import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useAutoScroll } from "./useAutoScroll";

// A stand-in for the scroll container, so the tests can read what the hook did
// without a real layout engine.
function fakeElement() {
  const listeners = {};
  return {
    scrollTop: 0,
    scrollHeight: 500,
    clientHeight: 100,
    addEventListener: vi.fn((name, cb) => {
      listeners[name] = cb;
    }),
    removeEventListener: vi.fn(),
    scroll() {
      listeners.scroll?.();
    },
  };
}

let frames;
const runFrames = () => {
  const due = frames;
  frames = [];
  due.forEach((callback) => callback());
};

beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (callback) => {
    frames.push(callback);
    return frames.length;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function mount(messages) {
  const el = fakeElement();
  const view = renderHook(
    (props) => {
      const api = useAutoScroll(props.messages);
      api.containerRef.current = el;
      return api;
    },
    { initialProps: { messages } },
  );
  return { el, ...view };
}

describe("useAutoScroll", () => {
  it("scrolls when a message is added", () => {
    const { el, rerender } = mount([]);

    rerender({ messages: [{ id: "m1" }] });
    act(() => runFrames());

    expect(el.scrollTop).toBe(500);
  });

  it("leaves the view alone when content grows in place and the user scrolled up", () => {
    const { el, rerender } = mount([{ id: "m1" }]);
    act(() => runFrames());
    el.scrollTop = 0;
    el.scroll();
    expect(el.scrollTop).toBe(0);

    rerender({ messages: [{ id: "m1" }] });
    act(() => runFrames());

    expect(el.scrollTop).toBe(0);
  });

  it("follows token updates once auto-scroll is on", () => {
    const { el, rerender, result } = mount([{ id: "m1" }]);
    act(() => runFrames());
    el.scrollTop = 0;
    el.scroll();

    act(() => result.current.toggle());
    el.scrollTop = 0;

    rerender({ messages: [{ id: "m1" }] });
    act(() => runFrames());

    expect(el.scrollTop).toBe(500);
  });

  it("jumps to the bottom when auto-scroll is switched on", () => {
    const { el, result } = mount([{ id: "m1" }]);
    el.scrollTop = 0;

    act(() => result.current.toggle());

    expect(el.scrollTop).toBe(500);
  });

  it("scrolls the next update after a send, even from the top", () => {
    const { el, rerender, result } = mount([{ id: "m1" }]);
    act(() => runFrames());
    el.scrollTop = 0;
    el.scroll();

    act(() => result.current.markSent());
    rerender({ messages: [{ id: "m1" }] });
    act(() => runFrames());
    expect(el.scrollTop).toBe(500);

    // The permission is one-shot: the following update leaves the view alone.
    el.scrollTop = 0;
    el.scroll();
    rerender({ messages: [{ id: "m1" }] });
    act(() => runFrames());
    expect(el.scrollTop).toBe(0);
  });

  it("stops listening when unmounted", () => {
    const { el, unmount } = mount([]);

    unmount();

    expect(el.removeEventListener).toHaveBeenCalledWith(
      "scroll",
      expect.any(Function),
    );
  });
});
