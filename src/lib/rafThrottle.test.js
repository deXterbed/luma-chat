import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createRafThrottle } from "./rafThrottle";

// A hand-driven animation frame queue, so these tests never depend on the
// browser's timing.
let frames = [];
let nextId = 1;

const runFrame = () => {
  const due = frames;
  frames = [];
  due.forEach((frame) => frame.callback());
};

beforeEach(() => {
  frames = [];
  nextId = 1;
  vi.stubGlobal("requestAnimationFrame", (callback) => {
    const id = nextId++;
    frames.push({ id, callback });
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id) => {
    frames = frames.filter((frame) => frame.id !== id);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const throttleFor = (apply, signal = new AbortController().signal) =>
  createRafThrottle({ signal, apply });

describe("createRafThrottle", () => {
  it("coalesces pushes within one frame into a single write", () => {
    const apply = vi.fn();
    const throttle = throttleFor(apply);

    throttle.push("h");
    throttle.push("he");
    throttle.push("hel");

    expect(apply).not.toHaveBeenCalled();
    expect(frames).toHaveLength(1);

    runFrame();

    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith("hel");
  });

  it("writes again in the next frame", () => {
    const apply = vi.fn();
    const throttle = throttleFor(apply);

    throttle.push("first");
    runFrame();
    throttle.push("second");
    runFrame();

    expect(apply.mock.calls).toEqual([["first"], ["second"]]);
  });

  it("schedules nothing until a token arrives", () => {
    const apply = vi.fn();
    throttleFor(apply);

    expect(frames).toHaveLength(0);
    runFrame();
    expect(apply).not.toHaveBeenCalled();
  });

  it("flush writes a held token immediately", () => {
    const apply = vi.fn();
    const throttle = throttleFor(apply);

    throttle.push("held");
    throttle.flush();

    expect(apply).toHaveBeenCalledWith("held");
    runFrame();
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("flush does nothing when no token is held", () => {
    const apply = vi.fn();
    const throttle = throttleFor(apply);

    throttle.flush();

    expect(apply).not.toHaveBeenCalled();
  });

  it("does not write twice when flush follows a frame", () => {
    const apply = vi.fn();
    const throttle = throttleFor(apply);

    throttle.push("only once");
    runFrame();
    throttle.flush();

    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("drops a frame that lands after abort, but flush still writes", () => {
    // The partial text is what gets saved when the user hits Stop, so the
    // last held chunk must not be lost just because a frame was cancelled.
    const apply = vi.fn();
    const controller = new AbortController();
    const throttle = throttleFor(apply, controller.signal);

    throttle.push("partial reasoning");
    controller.abort();
    runFrame();

    expect(apply).not.toHaveBeenCalled();

    throttle.flush();

    expect(apply).toHaveBeenCalledWith("partial reasoning");
  });
});
