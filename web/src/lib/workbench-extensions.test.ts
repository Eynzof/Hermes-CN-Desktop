// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RESERVED_COMMUNITY_ROUTE_PREFIXES,
  __resetWorkbenchExtensionsForTests,
  getWorkbenchExtensions,
  matchesExtensionPath,
  registerWorkbenchExtension,
  subscribeWorkbenchExtensions,
  useWorkbenchExtensions,
  workbenchExtensionItemKey,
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

  it("registers extensions in deterministic order and returns stable frozen snapshots", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeWorkbenchExtensions(listener);

    const extA: WorkbenchExtension = { id: "sample-a" };
    const extB: WorkbenchExtension = { id: "sample-b" };

    const disposeA = registerWorkbenchExtension(extA);
    const snap1 = getWorkbenchExtensions();
    expect(snap1.map((entry) => entry.id)).toEqual(["sample-a"]);
    expect(getWorkbenchExtensions()).toBe(snap1);
    expect(listener).toHaveBeenCalledTimes(1);

    const disposeB = registerWorkbenchExtension(extB);
    const snap2 = getWorkbenchExtensions();
    expect(snap2.map((entry) => entry.id)).toEqual(["sample-a", "sample-b"]);
    expect(snap2).not.toBe(snap1);
    expect(getWorkbenchExtensions()).toBe(snap2);
    expect(listener).toHaveBeenCalledTimes(2);

    disposeA();
    expect(getWorkbenchExtensions().map((entry) => entry.id)).toEqual(["sample-b"]);
    expect(listener).toHaveBeenCalledTimes(3);

    disposeB();
    expect(getWorkbenchExtensions()).toEqual([]);
    expect(listener).toHaveBeenCalledTimes(4);

    unsubscribe();
  });

  it("upserts by id in place without reordering existing extensions or conflicting with its own routes", () => {
    const extA1: WorkbenchExtension = {
      id: "ext-a",
      railSlots: { knowledge: { path: "/kb-v1" } },
      routes: [{ path: "/knowledge", element: null }],
    };
    const extB: WorkbenchExtension = {
      id: "ext-b",
      routes: [{ path: "/docs", element: null }],
    };
    const extA2: WorkbenchExtension = {
      id: "ext-a",
      railSlots: { knowledge: { path: "/kb-v2/" } },
      routes: [{ path: "/knowledge/", element: null }],
    };

    registerWorkbenchExtension(extA1);
    registerWorkbenchExtension(extB);
    registerWorkbenchExtension(extA2);

    const current = getWorkbenchExtensions();
    expect(current.map((entry) => entry.id)).toEqual(["ext-a", "ext-b"]);
    expect(current[0].railSlots?.knowledge?.path).toBe("/kb-v2");
    expect(current[0].routes?.[0].path).toBe("/knowledge");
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

    disposeV1();
    expect(getWorkbenchExtensions()).toHaveLength(1);
    expect(listener).toHaveBeenCalledTimes(2);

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

  it("validates extension/slot ids, control chars, surrounding whitespace, and unambiguous keys", () => {
    expect(() => registerWorkbenchExtension({ id: "" })).toThrow(/id/i);
    expect(() => registerWorkbenchExtension({ id: "   " })).toThrow(/id/i);
    expect(() => registerWorkbenchExtension({ id: " padded " })).toThrow(/whitespace/i);
    expect(() => registerWorkbenchExtension({ id: "bad\nid" })).toThrow(/control/i);

    expect(() =>
      registerWorkbenchExtension({
        id: "bad-slot-ws",
        bannerSlots: [{ id: " slot-1 ", render: () => null }],
      }),
    ).toThrow(/whitespace/i);

    expect(() =>
      registerWorkbenchExtension({
        id: "bad-slot-ctrl",
        accountSlots: [{ id: "acct\u0000", render: () => null }],
      }),
    ).toThrow(/control/i);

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

    // Unambiguous React keys prevent delimiter collisions.
    expect(workbenchExtensionItemKey("a:b", "c")).not.toBe(
      workbenchExtensionItemKey("a", "b:c"),
    );

    expect(getWorkbenchExtensions()).toEqual([]);
  });

  it("rejects built-in Community route collisions and keeps RESERVED_COMMUNITY_ROUTE_PREFIXES synced with app.tsx", () => {
    // Verify every built-in Route path in web/src/app.tsx (+ /guide) is reserved,
    // except explicit conditional U2 extension-overridable fallback routes (/knowledge).
    const extensionOverridableFallbacks = new Set(["knowledge"]);
    const appSource = fs.readFileSync(path.resolve(__dirname, "../app.tsx"), "utf8");
    const routeMatches = Array.from(appSource.matchAll(/<Route\s+path="([^"]+)"/g), (m) => m[1]);
    expect(routeMatches.length).toBeGreaterThan(20);
    for (const routePath of routeMatches) {
      if (routePath === "/" || routePath === "*") continue;
      const firstSeg = routePath.replace(/^\/+/, "").split("/")[0].toLowerCase();
      if (extensionOverridableFallbacks.has(firstSeg)) {
        // Must remain guarded by `!hasExtensionKnowledgeOverride` so overlays take over cleanly.
        expect(appSource).toContain("!hasExtensionKnowledgeOverride");
        expect(RESERVED_COMMUNITY_ROUTE_PREFIXES.has(firstSeg)).toBe(false);
        continue;
      }
      expect(RESERVED_COMMUNITY_ROUTE_PREFIXES.has(firstSeg)).toBe(true);
    }
    expect(RESERVED_COMMUNITY_ROUTE_PREFIXES.has("guide")).toBe(true);

    const reservedCases = [
      "/",
      "/guide",
      "/Guide",
      "/im/feishu",
      "/IM/feishu",
      "/%69m/feishu",
      "/tasks/special",
      "/groups/general",
      "/advanced/security",
      "/projects/main",
      "/wander-memory/custom",
      "/models/custom",
      "/skills/custom",
      "/wiki",
      "/wiki/page-1",
      "/mobile-access",
    ];
    for (const badPath of reservedCases) {
      expect(() =>
        registerWorkbenchExtension({
          id: "hijack",
          routes: [{ path: badPath, element: null }],
        }),
      ).toThrow(/reserved/i);
    }

    expect(getWorkbenchExtensions()).toEqual([]);
  });

  it("rejects malformed paths, query/hash/backslash/traversal, root wildcards/params, and duplicate routes across extensions", () => {
    const invalidRailPaths = [
      "knowledge",
      "//evil.example",
      "/knowledge//sub",
      "/knowledge\n",
      " /knowledge",
      "/knowledge?tab=1",
      "/knowledge#top",
      "/knowledge\\sub",
      "/knowledge/.",
      "/knowledge/../im",
      "/knowledge/%2e%2e/im",
      "/knowledge/%2fsub",
      "/knowledge/*",
      "/knowledge/:docId",
    ];
    for (const badPath of invalidRailPaths) {
      expect(() =>
        registerWorkbenchExtension({
          id: "bad-rail",
          railSlots: { knowledge: { path: badPath } },
        }),
      ).toThrow();
    }

    expect(() =>
      registerWorkbenchExtension({
        id: "bad-match-path",
        railSlots: { knowledge: { path: "/knowledge", matchPaths: ["/docs/*"] } },
      }),
    ).toThrow(/wildcard/i);

    const invalidRoutePaths = [
      "docs",
      "*",
      "/*",
      "/*/",
      "/**",
      " * ",
      "/:any",
      "/:any/*",
      "/knowledge/**",
      "/knowledge/*/edit",
      "/knowledge/:",
      "/knowledge?a=1",
      "/knowledge#frag",
      "/knowledge\\a",
      "/knowledge//sub",
      "/knowledge/../secret",
      "/knowledge/%2e/sub",
    ];
    for (const badPath of invalidRoutePaths) {
      expect(() =>
        registerWorkbenchExtension({
          id: "bad-route",
          routes: [{ path: badPath, element: null }],
        }),
      ).toThrow();
    }

    // Allowed non-reserved static, param, and trailing splat routes.
    const disposeValid = registerWorkbenchExtension({
      id: "valid-ext",
      routes: [
        { path: "/knowledge/", element: null },
        { path: "/knowledge/*", element: null },
        { path: "/enterprise/projects/:projectId", element: null },
      ],
    });
    expect(getWorkbenchExtensions()[0].routes?.map((r) => r.path)).toEqual([
      "/knowledge",
      "/knowledge/*",
      "/enterprise/projects/:projectId",
    ]);

    // Trailing slash / case duplicate within same extension.
    expect(() =>
      registerWorkbenchExtension({
        id: "same-ext-dup",
        routes: [
          { path: "/docs", element: null },
          { path: "/Docs/", element: null },
        ],
      }),
    ).toThrow(/duplicate/i);

    // Cross-extension duplicate (trailing slash, case, and structurally identical :param).
    expect(() =>
      registerWorkbenchExtension({
        id: "other-ext-1",
        routes: [{ path: "/knowledge/", element: null }],
      }),
    ).toThrow(/already registered/i);

    expect(() =>
      registerWorkbenchExtension({
        id: "other-ext-2",
        routes: [{ path: "/enterprise/projects/:otherId", element: null }],
      }),
    ).toThrow(/already registered/i);

    disposeValid();
    expect(getWorkbenchExtensions()).toEqual([]);
  });

  it("defeats post-registration mutation and stateful getter TOCTOU via single-pass clone and deep freeze", () => {
    const mutableMatchPaths = ["/docs"];
    const mutableRoutes: { path: string; element: null }[] = [{ path: "/knowledge", element: null }];
    const mutableExt: WorkbenchExtension = {
      id: "toctou-ext",
      railSlots: {
        knowledge: {
          path: "/knowledge",
          matchPaths: mutableMatchPaths,
        },
      },
      routes: mutableRoutes,
    };

    registerWorkbenchExtension(mutableExt);

    // Caller mutates original arrays after registration.
    mutableMatchPaths.push("/im/feishu");
    mutableRoutes.push({ path: "/im/feishu", element: null });

    const stored = getWorkbenchExtensions()[0];
    expect(stored.railSlots?.knowledge?.matchPaths).toEqual(["/docs"]);
    expect(stored.routes?.map((r) => r.path)).toEqual(["/knowledge"]);
    expect(Object.isFrozen(stored)).toBe(true);
    expect(Object.isFrozen(stored.routes)).toBe(true);
    expect(Object.isFrozen(stored.routes?.[0])).toBe(true);
    expect(Object.isFrozen(stored.railSlots?.knowledge?.matchPaths)).toBe(true);

    // Stateful getter changing value between reads cannot bypass validation.
    let reads = 0;
    const trickyRoute = {
      get path(): string {
        reads += 1;
        return reads === 1 ? "/account" : "/im/feishu";
      },
      element: null,
    };
    registerWorkbenchExtension({
      id: "getter-ext",
      routes: [trickyRoute],
    });
    expect(reads).toBe(1);
    const storedGetter = getWorkbenchExtensions().find((e) => e.id === "getter-ext");
    expect(storedGetter?.routes?.[0].path).toBe("/account");
  });

  it("isolates failing listeners so remaining subscribers still receive updates", () => {
    const goodBefore = vi.fn();
    const throwing = vi.fn(() => {
      throw new Error("subscriber boom");
    });
    const goodAfter = vi.fn();

    const u1 = subscribeWorkbenchExtensions(goodBefore);
    const u2 = subscribeWorkbenchExtensions(throwing);
    const u3 = subscribeWorkbenchExtensions(goodAfter);

    expect(() => registerWorkbenchExtension({ id: "notify-ext" })).not.toThrow();
    expect(goodBefore).toHaveBeenCalledTimes(1);
    expect(throwing).toHaveBeenCalledTimes(1);
    expect(goodAfter).toHaveBeenCalledTimes(1);

    u1();
    u2();
    u3();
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
