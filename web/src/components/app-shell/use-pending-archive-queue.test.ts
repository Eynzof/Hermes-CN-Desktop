// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ARCHIVE_COLLAPSE_MS,
  ARCHIVE_COUNTDOWN_MS,
  usePendingArchiveQueue,
} from "./use-pending-archive-queue";

describe("usePendingArchiveQueue", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-27T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("delays archive commit until countdown and collapse finish, updating remaining seconds", () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() => usePendingArchiveQueue({ onCommit }));

    act(() => {
      result.current.scheduleArchive("s-1");
    });

    expect(onCommit).not.toHaveBeenCalled();
    expect(result.current.pendingById.get("s-1")).toMatchObject({
      sessionId: "s-1",
      phase: "countdown",
      durationMs: ARCHIVE_COUNTDOWN_MS,
      remainingSec: 4,
    });

    act(() => {
      vi.advanceTimersByTime(2_100);
    });
    expect(onCommit).not.toHaveBeenCalled();
    expect(result.current.pendingById.get("s-1")?.remainingSec).toBe(2);

    // At 4000ms: transitions to collapsing phase, still not committed until collapse completes.
    act(() => {
      vi.advanceTimersByTime(ARCHIVE_COUNTDOWN_MS - 2_100);
    });
    expect(result.current.pendingById.get("s-1")?.phase).toBe("collapsing");
    expect(onCommit).not.toHaveBeenCalled();

    // After collapse completes: commits once and clears pending state.
    act(() => {
      vi.advanceTimersByTime(ARCHIVE_COLLAPSE_MS);
    });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith("s-1", { fromFlush: false });
    expect(result.current.pendingById.size).toBe(0);
  });

  it("cancels archive cleanly with zero backend commits", () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() => usePendingArchiveQueue({ onCommit }));

    act(() => {
      result.current.scheduleArchive("s-1");
    });
    act(() => {
      vi.advanceTimersByTime(2_500);
    });

    let cancelled = false;
    act(() => {
      cancelled = result.current.cancelArchive("s-1");
    });
    expect(cancelled).toBe(true);
    expect(result.current.pendingById.size).toBe(0);

    act(() => {
      vi.advanceTimersByTime(ARCHIVE_COUNTDOWN_MS + ARCHIVE_COLLAPSE_MS + 1_000);
    });
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("runs multiple concurrent countdowns independently without interference", () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() => usePendingArchiveQueue({ onCommit }));

    act(() => {
      result.current.scheduleArchive("s-a");
    });
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    act(() => {
      result.current.scheduleArchive("s-b");
    });
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    act(() => {
      result.current.scheduleArchive("s-c");
    });

    expect(result.current.pendingById.size).toBe(3);

    // Undo s-b only; s-a and s-c stay independent.
    act(() => {
      result.current.cancelArchive("s-b");
    });
    expect(result.current.pendingIds.has("s-a")).toBe(true);
    expect(result.current.pendingIds.has("s-b")).toBe(false);
    expect(result.current.pendingIds.has("s-c")).toBe(true);

    // Advance to t=4000+220ms: s-a commits, s-c still counting down.
    act(() => {
      vi.advanceTimersByTime(1_000 + ARCHIVE_COLLAPSE_MS);
    });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenLastCalledWith("s-a", { fromFlush: false });
    expect(result.current.pendingById.get("s-c")?.phase).toBe("countdown");

    // Advance remaining ~3000ms for s-c to commit (scheduled at t=3000 -> commits at t=7220ms).
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(onCommit).toHaveBeenCalledTimes(2);
    expect(onCommit).toHaveBeenLastCalledWith("s-c", { fromFlush: false });
    expect(result.current.pendingById.size).toBe(0);
  });

  it("flushes un-cancelled entries idempotently on beforeunload and unmount", () => {
    const onCommit = vi.fn();
    const { result, unmount } = renderHook(() => usePendingArchiveQueue({ onCommit }));

    act(() => {
      result.current.scheduleArchive("s-flush-1");
      result.current.scheduleArchive("s-flush-2");
    });

    // beforeunload flushes once
    act(() => {
      window.dispatchEvent(new Event("beforeunload"));
    });
    expect(onCommit).toHaveBeenCalledTimes(2);
    expect(onCommit).toHaveBeenCalledWith("s-flush-1", { fromFlush: true });
    expect(onCommit).toHaveBeenCalledWith("s-flush-2", { fromFlush: true });

    // Subsequent unmount must NOT double-fire
    unmount();
    expect(onCommit).toHaveBeenCalledTimes(2);
  });

  it("prunes entries when the session disappears externally without duplicating commits", () => {
    const onCommit = vi.fn();
    const { result, rerender } = renderHook(
      ({ liveIds }: { liveIds: Set<string> }) =>
        usePendingArchiveQueue({ onCommit, liveSessionIds: liveIds }),
      { initialProps: { liveIds: new Set(["s-1", "s-2"]) } },
    );

    act(() => {
      result.current.scheduleArchive("s-1");
    });
    expect(result.current.pendingIds.has("s-1")).toBe(true);

    rerender({ liveIds: new Set(["s-2"]) });
    expect(result.current.pendingIds.has("s-1")).toBe(false);

    act(() => {
      vi.advanceTimersByTime(ARCHIVE_COUNTDOWN_MS + ARCHIVE_COLLAPSE_MS);
    });
    expect(onCommit).not.toHaveBeenCalled();
  });
});
