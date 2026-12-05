// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetAppVisibilityForTests, setNativeWindowHidden } from "@/lib/app-visibility";
import { useVisibleInterval } from "./use-visible-interval";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  __resetAppVisibilityForTests();
});

describe("useVisibleInterval", () => {
  it("ticks only while the window is visible", () => {
    const tick = vi.fn();
    renderHook(() => useVisibleInterval(tick, 1000));
    vi.advanceTimersByTime(3000);
    expect(tick).toHaveBeenCalledTimes(3);

    setNativeWindowHidden(true);
    vi.advanceTimersByTime(60_000);
    expect(tick).toHaveBeenCalledTimes(3);

    setNativeWindowHidden(false);
    vi.advanceTimersByTime(1000);
    expect(tick).toHaveBeenCalledTimes(4);
  });

  it("can catch up as soon as the window comes back", () => {
    const tick = vi.fn();
    renderHook(() => useVisibleInterval(tick, 5000, { catchUpOnVisible: true }));
    setNativeWindowHidden(true);
    vi.advanceTimersByTime(20_000);
    setNativeWindowHidden(false);
    expect(tick).toHaveBeenCalledTimes(1);
  });

  it("does nothing when disabled and stops on unmount", () => {
    const tick = vi.fn();
    const { rerender, unmount } = renderHook(({ ms }) => useVisibleInterval(tick, ms), {
      initialProps: { ms: null as number | null },
    });
    vi.advanceTimersByTime(10_000);
    expect(tick).not.toHaveBeenCalled();
    rerender({ ms: 1000 });
    vi.advanceTimersByTime(1000);
    unmount();
    vi.advanceTimersByTime(10_000);
    expect(tick).toHaveBeenCalledTimes(1);
  });
});
