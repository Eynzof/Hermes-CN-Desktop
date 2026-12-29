// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  __resetWorkbenchExtensionsForTests,
  getWorkbenchExtensions,
  matchesExtensionPath,
  registerWorkbenchExtension,
  subscribeWorkbenchExtensions,
  useWorkbenchExtensions,
  type WorkbenchExtension,
} from "./workbench-extensions";

describe("workbench-extensions registry", () => {
  afterEach(() => {
    __resetWorkbenchExtensionsForTests();
  });

  it("returns a stable empty snapshot reference between mutations", () => {
    const first = getWorkbenchExtensions();
    const second = getWorkbenchExtensions();

    expect(first).toEqual([]);
    expect(second).toBe(first);
  });

  it("registers extensions in deterministic order and returns stable snapshots", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeWorkbenchExtensions(listener);

    const extA: WorkbenchExtension = { id: "sample-a" };
    const extB: WorkbenchExtension = { id: "sample-b" };

    const disposeA = registerWorkbenchExtension(extA);
    const snap1 = getWorkbenchExtensions();
    expect(snap1).toEqual([extA]);
    expect(getWorkbenchExtensions()).toBe(snap1);
    expect(listener).toHaveBeenCalledTimes(1);

    const disposeB = registerWorkbenchExtension(extB);
    const snap2 = getWorkbenchExtensions();
    expect(snap2).toEqual([extA, extB]);
    expect(snap2).not.toBe(snap1);
    expect(getWorkbenchExtensions()).toBe(snap2);
    expect(listener).toHaveBeenCalledTimes(2);

    disposeA();
    expect(getWorkbenchExtensions()).toEqual([extB]);
    expect(listener).toHaveBeenCalledTimes(3);

    disposeB();
    expect(getWorkbenchExtensions()).toEqual([]);
    expect(listener).toHaveBeenCalledTimes(4);

    unsubscribe();
  });

  it("upserts by id in place without reordering existing extensions", () => {
    const extA1: WorkbenchExtension = { id: "ext-a", railSlots: { knowledge: { path: "/kb-v1" } } };
    const extB: WorkbenchExtension = { id: "ext-b" };
    const extA2: WorkbenchExtension = { id: "ext-a", railSlots: { knowledge: { path: "/kb-v2" } } };

    registerWorkbenchExtension(extA1);
    registerWorkbenchExtension(extB);
    registerWorkbenchExtension(extA2);

    const current = getWorkbenchExtensions();
    expect(current.map((entry) => entry.id)).toEqual(["ext-a", "ext-b"]);
    expect(current[0]).toBe(extA2);
    expect(current[0].railSlots?.knowledge?.path).toBe("/kb-v2");
  });

  it("makes disposers idempotent and ignores stale disposers after upsert", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeWorkbenchExtensions(listener);

    const disposeV1 = registerWorkbenchExtension({ id: "sample-id" });
    expect(listener).toHaveBeenCalledTimes(1);

    const disposeV2 = registerWorkbenchExtension({
      id: "sample-id",
      railSlots: { knowledge: { path: "/knowledge" } },
    });
    expect(listener).toHaveBeenCalledTimes(2);

    // Calling the stale disposer must not remove the newer registration.
    disposeV1();
    expect(getWorkbenchExtensions()).toHaveLength(1);
    expect(listener).toHaveBeenCalledTimes(2);

    // Calling the active disposer removes once and is idempotent afterwards.
    disposeV2();
    disposeV2();
    expect(getWorkbenchExtensions()).toEqual([]);
    expect(listener).toHaveBeenCalledTimes(3);

    unsubscribe();
  });

  it("updates useWorkbenchExtensions subscribers reactively", () => {
    const { result } = renderHook(() => useWorkbenchExtensions());
    expect(result.current).toEqual([]);

    let dispose: (() => void) | undefined;
    act(() => {
      dispose = registerWorkbenchExtension({ id: "reactive-ext" });
    });
    expect(result.current.map((entry) => entry.id)).toEqual(["reactive-ext"]);

    act(() => {
      dispose?.();
    });
    expect(result.current).toEqual([]);
  });

  it("validates extension ids and route/rail paths", () => {
    expect(() => registerWorkbenchExtension({ id: "" })).toThrow(/id/i);
    expect(() => registerWorkbenchExtension({ id: "   " })).toThrow(/id/i);

    expect(() =>
      registerWorkbenchExtension({
        id: "bad-rail",
        railSlots: { knowledge: { path: "knowledge" } },
      }),
    ).toThrow(/start with a single "\/"/);

    expect(() =>
      registerWorkbenchExtension({
        id: "proto-relative-rail",
        railSlots: { knowledge: { path: "//evil.example" } },
      }),
    ).toThrow(/start with a single "\/"/);

    expect(() =>
      registerWorkbenchExtension({
        id: "control-char-rail",
        railSlots: { knowledge: { path: "/knowledge\n" } },
      }),
    ).toThrow(/control characters/i);

    expect(() =>
      registerWorkbenchExtension({
        id: "bad-match-path",
        railSlots: { knowledge: { path: "/knowledge", matchPaths: ["docs"] } },
      }),
    ).toThrow(/start with a single "\/"/);

    expect(() =>
      registerWorkbenchExtension({
        id: "bad-route",
        routes: [{ path: "docs", element: null }],
      }),
    ).toThrow(/start with a single "\/"/);

    expect(() =>
      registerWorkbenchExtension({
        id: "wildcard-route",
        routes: [{ path: "*", element: null }],
      }),
    ).toThrow(/wildcard/i);

    expect(() =>
      registerWorkbenchExtension({
        id: "slash-wildcard-route",
        routes: [{ path: "/*", element: null }],
      }),
    ).toThrow(/wildcard/i);

    expect(() =>
      registerWorkbenchExtension({
        id: "wildcard-padded-route",
        routes: [{ path: " * ", element: null }],
      }),
    ).toThrow(/wildcard/i);

    expect(() =>
      registerWorkbenchExtension({
        id: "dup-route",
        routes: [
          { path: "/knowledge", element: null },
          { path: "/knowledge", element: null },
        ],
      }),
    ).toThrow(/duplicate/i);

    expect(() =>
      registerWorkbenchExtension({
        id: "empty-slot-id",
        bannerSlots: [{ id: "  ", render: () => null }],
      }),
    ).toThrow(/id/i);

    expect(() =>
      registerWorkbenchExtension({
        id: "dup-slot-id",
        accountSlots: [
          { id: "acct", render: () => null },
          { id: "acct", render: () => null },
        ],
      }),
    ).toThrow(/duplicate/i);

    expect(getWorkbenchExtensions()).toEqual([]);
  });

  it("matches paths strictly at segment boundaries", () => {
    expect(matchesExtensionPath("/knowledge", "/knowledge")).toBe(true);
    expect(matchesExtensionPath("/knowledge/", "/knowledge")).toBe(true);
    expect(matchesExtensionPath("/knowledge", "/knowledge/")).toBe(true);
    expect(matchesExtensionPath("/knowledge/search", "/knowledge")).toBe(true);
    expect(matchesExtensionPath("/knowledge/a/b", "/knowledge")).toBe(true);

    expect(matchesExtensionPath("/knowledge-other", "/knowledge")).toBe(false);
    expect(matchesExtensionPath("/docs", "/knowledge")).toBe(false);

    expect(matchesExtensionPath("/docs/item", "/knowledge", ["/docs"])).toBe(true);
    expect(matchesExtensionPath("/docs-archive", "/knowledge", ["/docs"])).toBe(false);

    expect(matchesExtensionPath("/", "/")).toBe(true);
    expect(matchesExtensionPath("/settings", "/")).toBe(false);
    expect(matchesExtensionPath("knowledge", "/knowledge")).toBe(false);
    expect(matchesExtensionPath("/knowledge", "knowledge")).toBe(false);
  });

  it("resets registry cleanly and avoids redundant notifications when already empty", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeWorkbenchExtensions(listener);

    __resetWorkbenchExtensionsForTests();
    expect(listener).not.toHaveBeenCalled();

    const emptySnap = getWorkbenchExtensions();
    registerWorkbenchExtension({ id: "temp" });
    expect(listener).toHaveBeenCalledTimes(1);

    __resetWorkbenchExtensionsForTests();
    expect(getWorkbenchExtensions()).toBe(emptySnap);
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
  });
});
