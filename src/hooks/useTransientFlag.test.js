import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useTransientFlag } from "./useTransientFlag";

describe("useTransientFlag", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts off", () => {
    const { result } = renderHook(() => useTransientFlag(1000));

    expect(result.current[0]).toBe(false);
  });

  it("turns on when shown", () => {
    const { result } = renderHook(() => useTransientFlag(1000));

    act(() => result.current[1]());

    expect(result.current[0]).toBe(true);
  });

  it("clears itself only after the duration", () => {
    const { result } = renderHook(() => useTransientFlag(1000));

    act(() => result.current[1]());
    act(() => vi.advanceTimersByTime(999));
    expect(result.current[0]).toBe(true);

    act(() => vi.advanceTimersByTime(1));
    expect(result.current[0]).toBe(false);
  });

  it("hides immediately and drops the pending clear", () => {
    const { result } = renderHook(() => useTransientFlag(1000));

    act(() => result.current[1]());
    act(() => result.current[2]());
    expect(result.current[0]).toBe(false);
    // The pending clear was cancelled with the effect, not left to fire later
    // against a flag the user has already dismissed.
    expect(vi.getTimerCount()).toBe(0);

    act(() => vi.advanceTimersByTime(5000));
    expect(result.current[0]).toBe(false);
  });

  it("keeps one timer when shown again while already on", () => {
    const { result } = renderHook(() => useTransientFlag(1000));

    act(() => result.current[1]());
    act(() => result.current[1]());

    expect(vi.getTimerCount()).toBe(1);

    act(() => vi.advanceTimersByTime(1000));
    expect(result.current[0]).toBe(false);
  });

  it("clears its timer on unmount", () => {
    const { result, unmount } = renderHook(() => useTransientFlag(1000));

    act(() => result.current[1]());
    unmount();

    expect(vi.getTimerCount()).toBe(0);
  });
});
