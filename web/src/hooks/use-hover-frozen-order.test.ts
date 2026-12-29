// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import {
  DEFAULT_FREEZE_LEAVE_DEBOUNCE_MS,
  DEFAULT_FREEZE_SCROLL_SETTLE_MS,
  collectVisibleSidebarSessions,
  reconcileFrozenOrder,
  useHoverFrozenOrder,
  useSidebarFreezeInteraction,
} from "./use-hover-frozen-order";

interface Item {
  id: string;
  label: string;
}

function makeSession(id: string, profile = "default"): SessionSummary {
  return {
    id,
    title: id,
    model: "claude-opus-5-5",
    started_at: 100,
    ended_at: 110,
    last_active: 110,
    message_count: 2,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
    profile,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("useHoverFrozenOrder & reconcileFrozenOrder (1.12a)", () => {
  it("preserves frozen key order while updating item contents in place, dropping deleted, and appending new", () => {
    const items: Item[] = [
      { id: "c", label: "C-live" },
      { id: "a", label: "A-live" },
      { id: "d", label: "D-new" },
    ];
    const { ordered, nextKeys } = reconcileFrozenOrder(items, (i) => i.id, ["a", "b", "c"]);
    expect(ordered).toEqual([
      { id: "a", label: "A-live" },
      { id: "c", label: "C-live" },
      { id: "d", label: "D-new" },
    ]);
    expect(nextKeys).toEqual(["a", "b", "c", "d"]);
  });

  it("holds order while frozen, resets on resetKey change, and releases to live order on unfreeze", () => {
    const keyOf = (i: Item) => i.id;
    const initial: Item[] = [
      { id: "a", label: "A1" },
      { id: "b", label: "B1" },
      { id: "c", label: "C1" },
    ];

    const { result, rerender } = renderHook(
      ({ items, frozen, resetKey }: { items: Item[]; frozen: boolean; resetKey?: string }) =>
        useHoverFrozenOrder(items, keyOf, { frozen, resetKey }),
      { initialProps: { items: initial, frozen: false, resetKey: "r1" } },
    );

    expect(result.current.map((i) => i.id)).toEqual(["a", "b", "c"]);

    // Enter freeze then background message reorders c to top and updates a's label
    rerender({ items: initial, frozen: true, resetKey: "r1" });
    rerender({
      items: [
        { id: "c", label: "C2-unread" },
        { id: "a", label: "A2-running" },
        { id: "b", label: "B1" },
        { id: "d", label: "D-arrived" },
      ],
      frozen: true,
      resetKey: "r1",
    });

    expect(result.current).toEqual([
      { id: "a", label: "A2-running" },
      { id: "b", label: "B1" },
      { id: "c", label: "C2-unread" },
      { id: "d", label: "D-arrived" },
    ]);

    // User switches filter/sort (resetKey changes) -> adopts authoritative order immediately even while frozen
    rerender({
      items: [
        { id: "c", label: "C2-unread" },
        { id: "a", label: "A2-running" },
      ],
      frozen: true,
      resetKey: "r2",
    });
    expect(result.current.map((i) => i.id)).toEqual(["c", "a"]);

    // Unfreeze releases smoothly to live order
    rerender({
      items: [
        { id: "a", label: "A3" },
        { id: "c", label: "C3" },
      ],
      frozen: false,
      resetKey: "r2",
    });
    expect(result.current.map((i) => i.id)).toEqual(["a", "c"]);
  });

  it("handles pointer hover 250ms leave debounce, pointer press, scroll settle, menu open, and feature toggle off", () => {
    vi.useFakeTimers();

    const { result, rerender } = renderHook(
      ({ enabled, menuOpen }: { enabled: boolean; menuOpen: boolean }) =>
        useSidebarFreezeInteraction({ enabled, menuOpen }),
      { initialProps: { enabled: true, menuOpen: false } },
    );

    expect(result.current.frozen).toBe(false);

    // Pointer enter freezes immediately; leave waits 250ms; re-enter cancels release
    act(() => {
      result.current.containerProps.onPointerEnter({ pointerType: "mouse" } as any);
    });
    expect(result.current.frozen).toBe(true);

    act(() => {
      result.current.containerProps.onPointerLeave({ pointerType: "mouse" } as any);
      vi.advanceTimersByTime(DEFAULT_FREEZE_LEAVE_DEBOUNCE_MS - 50);
    });
    expect(result.current.frozen).toBe(true);

    act(() => {
      result.current.containerProps.onPointerEnter({ pointerType: "mouse" } as any);
      vi.advanceTimersByTime(DEFAULT_FREEZE_LEAVE_DEBOUNCE_MS);
    });
    expect(result.current.frozen).toBe(true);

    act(() => {
      result.current.containerProps.onPointerLeave({ pointerType: "mouse" } as any);
      vi.advanceTimersByTime(DEFAULT_FREEZE_LEAVE_DEBOUNCE_MS);
    });
    expect(result.current.frozen).toBe(false);

    // Pointer down freezes until window pointerup
    act(() => {
      result.current.containerProps.onPointerDownCapture();
    });
    expect(result.current.frozen).toBe(true);
    act(() => {
      window.dispatchEvent(new Event("pointerup"));
    });
    expect(result.current.frozen).toBe(false);

    // Scroll freezes until settle timer completes
    act(() => {
      result.current.containerProps.onScrollCapture();
    });
    expect(result.current.frozen).toBe(true);
    act(() => {
      vi.advanceTimersByTime(DEFAULT_FREEZE_SCROLL_SETTLE_MS);
    });
    expect(result.current.frozen).toBe(false);

    // Context menu freezes until closed, and disabling feature flag unfreezes immediately
    rerender({ enabled: true, menuOpen: true });
    expect(result.current.frozen).toBe(true);
    rerender({ enabled: false, menuOpen: true });
    expect(result.current.frozen).toBe(false);

    // P1-1: window blur and hidden visibilitychange release hover freeze immediately
    rerender({ enabled: true, menuOpen: false });
    act(() => {
      result.current.containerProps.onPointerEnter({ pointerType: "mouse" } as any);
    });
    expect(result.current.frozen).toBe(true);
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(result.current.frozen).toBe(false);

    act(() => {
      result.current.containerProps.onPointerEnter({ pointerType: "mouse" } as any);
    });
    expect(result.current.frozen).toBe(true);
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    try {
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(result.current.frozen).toBe(false);
    } finally {
      Object.defineProperty(document, "hidden", { configurable: true, value: false });
    }
  });

  it("flattens visible sidebar sessions matching collapsed folders and active-in-collapsed exception", () => {
    const sActive = makeSession("s-active");
    const sPin = makeSession("s-pin");
    const sFolderOpen = makeSession("s-f-open");
    const sFolderCollapsedActive = makeSession("s-f-col-active");
    const sFolderCollapsedHidden = makeSession("s-f-col-hidden");
    const sRecent = makeSession("s-recent");

    const visible = collectVisibleSidebarSessions({
      isFilteredView: false,
      filteredSessions: [],
      active: [sActive],
      pinnedTopItems: [
        { type: "pin", topId: "pin:s-pin", session: sPin },
        {
          type: "folder",
          topId: "folder:f1",
          folder: { id: "f1", name: "展开目录", icon: "folder", color: "blue", createdAt: 1, updatedAt: 1 },
          sessions: [sFolderOpen],
        },
        {
          type: "folder",
          topId: "folder:f2",
          folder: { id: "f2", name: "折叠目录", icon: "folder", color: "amber", createdAt: 2, updatedAt: 2 },
          sessions: [sFolderCollapsedHidden, sFolderCollapsedActive],
        },
      ],
      recent: [sRecent],
      collapsedFolderIds: new Set(["f2"]),
      uncategorizedCollapsed: false,
      activeSessionId: "s-f-col-active",
      activeOwner: "default",
      ownerOf: (s) => s.profile ?? "default",
    });

    expect(visible.map((v) => v.id)).toEqual([
      "s-active",
      "s-pin",
      "s-f-open",
      "s-f-col-active",
      "s-recent",
    ]);
  });
});
