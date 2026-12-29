// @vitest-environment jsdom
import { createStore } from "jotai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { __resetUiStoreForTests, readUiValue } from "@/lib/ui-store";
import {
  SIDEBAR_COLLAPSED_UI_KEY,
  areVisibleSidebarSessionsEqual,
  sidebarCollapsedAtom,
  sidebarPeekingAtom,
  toggleSidebarCollapsedAtom,
  visibleSidebarSessionsAtom,
} from "./sidebar-collapse";

beforeEach(() => {
  __resetUiStoreForTests();
});

afterEach(() => {
  __resetUiStoreForTests();
});

describe("sidebar-collapse store (1.14)", () => {
  it("persists collapsed state in ui-store and clears peeking when expanded", () => {
    const store = createStore();
    expect(store.get(sidebarCollapsedAtom)).toBe(false);
    expect(store.get(sidebarPeekingAtom)).toBe(false);

    store.set(sidebarCollapsedAtom, true);
    expect(store.get(sidebarCollapsedAtom)).toBe(true);
    expect(readUiValue(SIDEBAR_COLLAPSED_UI_KEY, false)).toBe(true);

    // Peek while collapsed
    store.set(sidebarPeekingAtom, true);
    expect(store.get(sidebarPeekingAtom)).toBe(true);

    // Toggling open clears peeking automatically
    store.set(toggleSidebarCollapsedAtom);
    expect(store.get(sidebarCollapsedAtom)).toBe(false);
    expect(store.get(sidebarPeekingAtom)).toBe(false);
    expect(readUiValue(SIDEBAR_COLLAPSED_UI_KEY, true)).toBe(false);
  });

  it("rehydrates collapsed state from persisted ui-store on mount", () => {
    __resetUiStoreForTests({ [SIDEBAR_COLLAPSED_UI_KEY]: true });
    const store = createStore();
    const unsub = store.sub(sidebarCollapsedAtom, () => {});
    try {
      expect(store.get(sidebarCollapsedAtom)).toBe(true);
    } finally {
      unsub();
    }
  });

  it("tracks visibleSidebarSessionsAtom and compares session lists accurately", () => {
    const store = createStore();
    const a = [{ id: "s1", profile: "default" }, { id: "s2", profile: "work" }];
    const b = [{ id: "s1", profile: "default" }, { id: "s2", profile: "work" }];
    const c = [{ id: "s2", profile: "work" }, { id: "s1", profile: "default" }];

    store.set(visibleSidebarSessionsAtom, a);
    expect(store.get(visibleSidebarSessionsAtom)).toEqual(a);
    expect(areVisibleSidebarSessionsEqual(a, b)).toBe(true);
    expect(areVisibleSidebarSessionsEqual(a, c)).toBe(false);
  });
});
