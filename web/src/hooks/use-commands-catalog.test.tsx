// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CommandsCatalogResult } from "@hermes/protocol";

const gatewayMocks = vi.hoisted(() => ({
  getCommandsCatalog: vi.fn(),
  connectionState: "open" as "open" | "closed",
}));

const transportMocks = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
}));

vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({
    getCommandsCatalog: gatewayMocks.getCommandsCatalog,
    connectionState: gatewayMocks.connectionState,
  }),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: transportMocks.fetchJSON,
  postJSON: vi.fn(),
  putJSON: vi.fn(),
  deleteJSON: vi.fn(),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "slash",
}));

import {
  __resetCommandsCatalogCacheForTests,
  CATALOG_FOCUS_REFETCH_MIN_GAP_MS,
  useCommandsCatalog,
} from "./use-commands-catalog";
import { useSkills } from "./use-skills";
import { getGatewayClient } from "@/lib/gateway-client";
import { getSlashCatalogSkillRegistry } from "@/lib/slash-catalog";

function makeCatalog(skillKeys: string[]): CommandsCatalogResult {
  const skills: CommandsCatalogResult["skills"] = {};
  const pairs: Array<[string, string]> = [["/compress", "Compress context"]];
  for (const key of skillKeys) {
    skills[key] = { usage: 0, origin: "local" };
    pairs.push([key, `Skill ${key}`]);
  }
  return {
    pairs,
    sub: {},
    canon: {},
    commands: { "/compress": { desktop: null, slash_exec: true } },
    categories: [{ name: "Session", commands: [["/compress", "Compress context"]] }],
    skills,
    skill_count: skillKeys.length,
    warning: "",
    plugin_discovery_error: "",
    plugin_commands: {},
    plugin_busy_commands: [],
    retired: {},
  };
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  __resetCommandsCatalogCacheForTests();
  gatewayMocks.connectionState = "open";
});

describe("useCommandsCatalog cross-profile race & focus/external-import sync (R3 P1)", () => {
  it("prevents a delayed profile A catalog response from overwriting profile B's active slash menu", async () => {
    let resolveA!: (res: CommandsCatalogResult) => void;
    const catalogA = makeCatalog(["/dev-probe", "/my-display", "/normal-cmd", "/reviewme"]);
    const catalogB = makeCatalog(["/other-only"]);

    gatewayMocks.getCommandsCatalog.mockImplementation(({ profile }: { profile?: string | null }) => {
      if (profile === "slash") {
        return new Promise<CommandsCatalogResult>((resolve) => {
          resolveA = resolve;
        });
      }
      return Promise.resolve(catalogB);
    });

    const { result, rerender } = renderHook(
      ({ profile }: { profile: string }) => useCommandsCatalog({ profile }),
      { initialProps: { profile: "slash" } },
    );

    await waitFor(() => expect(gatewayMocks.getCommandsCatalog).toHaveBeenCalledTimes(1));

    // Switch to profile B while A's RPC is still pending
    rerender({ profile: "other" });

    await waitFor(() => {
      const reg = getSlashCatalogSkillRegistry(result.current.commands);
      expect(reg?.loaded).toBe(true);
      expect(Array.from(reg?.tokens.keys() ?? [])).toEqual(["other-only"]);
    });

    // Late A response resolves -> MUST NOT overwrite B's active state!
    await act(async () => {
      resolveA(catalogA);
      await Promise.resolve();
      await Promise.resolve();
    });

    const regAfterLateA = getSlashCatalogSkillRegistry(result.current.commands);
    expect(regAfterLateA?.loaded).toBe(true);
    expect(Array.from(regAfterLateA?.tokens.keys() ?? [])).toEqual(["other-only"]);
    expect(result.current.rawCatalog?.skills).toEqual({
      "/other-only": { usage: 0, origin: "local" },
    });
  });

  it("refreshes commands.catalog on window focus (throttled at 2s) so externally imported skills appear in mounted `/` menu", async () => {
    let now = 600_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const initialCatalog = makeCatalog(["/normal-cmd"]);
      const updatedCatalog = makeCatalog(["/normal-cmd", "/external-after-focus"]);

      gatewayMocks.getCommandsCatalog
        .mockResolvedValueOnce(initialCatalog)
        .mockResolvedValueOnce(updatedCatalog);

      transportMocks.fetchJSON
        .mockResolvedValueOnce([
          { name: "normal-cmd", description: "Normal", category: "data", enabled: true, provenance: "agent" },
        ])
        .mockResolvedValueOnce([
          { name: "normal-cmd", description: "Normal", category: "data", enabled: true, provenance: "agent" },
          { name: "external-after-focus", description: "External import", category: "data", enabled: true, provenance: "agent" },
        ]);

      const qc = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: 30_000 } },
      });
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      );

      const { result } = renderHook(
        () => ({
          skills: useSkills("slash"),
          catalog: useCommandsCatalog({ profile: "slash" }),
        }),
        { wrapper },
      );

      await waitFor(() =>
        expect(Object.keys(result.current.catalog.rawCatalog?.skills ?? {})).toEqual(["/normal-cmd"]),
      );
      await waitFor(() => expect(result.current.skills.data).toHaveLength(1));

      // Focus at 1,999ms -> throttled, 0 extra catalog RPCs
      now += CATALOG_FOCUS_REFETCH_MIN_GAP_MS - 1;
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(gatewayMocks.getCommandsCatalog).toHaveBeenCalledTimes(1);

      // Focus after 2.3s -> triggers 1 fresh catalog RPC and surfaces /external-after-focus immediately
      now += 301;
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });

      await waitFor(() =>
        expect(Object.keys(result.current.catalog.rawCatalog?.skills ?? {})).toEqual([
          "/normal-cmd",
          "/external-after-focus",
        ]),
      );
      expect(gatewayMocks.getCommandsCatalog).toHaveBeenCalledTimes(2);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("refreshes commands.catalog immediately when useSkills detects a new externally imported skill without a focus event", async () => {
    const initialCatalog = makeCatalog(["/normal-cmd"]);
    const updatedCatalog = makeCatalog(["/normal-cmd", "/external-manual-sync"]);

    gatewayMocks.getCommandsCatalog
      .mockResolvedValueOnce(initialCatalog)
      .mockResolvedValueOnce(updatedCatalog);

    transportMocks.fetchJSON
      .mockResolvedValueOnce([
        { name: "normal-cmd", description: "Normal", category: "data", enabled: true, provenance: "agent" },
      ])
      .mockResolvedValueOnce([
        { name: "normal-cmd", description: "Normal", category: "data", enabled: true, provenance: "agent" },
        {
          name: "external-manual-sync",
          description: "Imported externally",
          category: "data",
          enabled: true,
          provenance: "agent",
        },
      ]);

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 30_000 } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(
      () => ({
        skills: useSkills("slash"),
        catalog: useCommandsCatalog({ profile: "slash" }),
      }),
      { wrapper },
    );

    await waitFor(() =>
      expect(Object.keys(result.current.catalog.rawCatalog?.skills ?? {})).toEqual(["/normal-cmd"]),
    );
    await waitFor(() => expect(result.current.skills.data).toHaveLength(1));

    // Manual skills refresh detects externally added skill -> immediately syncs mounted commands.catalog
    await act(async () => {
      await result.current.skills.refetch();
    });

    await waitFor(() =>
      expect(Object.keys(result.current.catalog.rawCatalog?.skills ?? {})).toEqual([
        "/normal-cmd",
        "/external-manual-sync",
      ]),
    );
    expect(gatewayMocks.getCommandsCatalog).toHaveBeenCalledTimes(2);
  });

  it("drops a held initial commands.catalog response invalidated during flight and triggers 1 coalesced trailing refetch (R4 P1-1 early-held)", async () => {
    let now = 700_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      let releaseFirst!: (res: CommandsCatalogResult) => void;
      let releaseSecond!: (res: CommandsCatalogResult) => void;
      const staleFirst = makeCatalog(["/early-only"]);
      const freshSecond = makeCatalog(["/early-only", "/external-after-focus"]);

      gatewayMocks.getCommandsCatalog
        .mockImplementationOnce(
          () =>
            new Promise<CommandsCatalogResult>((resolve) => {
              releaseFirst = resolve;
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise<CommandsCatalogResult>((resolve) => {
              releaseSecond = resolve;
            }),
        );

      transportMocks.fetchJSON
        .mockResolvedValueOnce([
          { name: "early-only", description: "Early", category: "data", enabled: true, provenance: "agent" },
        ])
        .mockResolvedValueOnce([
          { name: "early-only", description: "Early", category: "data", enabled: true, provenance: "agent" },
          {
            name: "external-after-focus",
            description: "External import",
            category: "data",
            enabled: true,
            provenance: "agent",
          },
        ]);

      const qc = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: 30_000 } },
      });
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      );

      const { result } = renderHook(
        () => ({
          skills: useSkills("early"),
          catalog: useCommandsCatalog({ profile: "early" }),
        }),
        { wrapper },
      );

      await waitFor(() => expect(gatewayMocks.getCommandsCatalog).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(result.current.skills.data).toHaveLength(1));

      // Advance 2.2s and trigger 3 rapid focus bursts (0, 40, 80ms) while RPC #1 is still held
      now += CATALOG_FOCUS_REFETCH_MIN_GAP_MS + 200;
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      now += 40;
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      now += 40;
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });

      await waitFor(() => expect(result.current.skills.data).toHaveLength(2));
      // Still only 1 RPC while RPC #1 is in flight (no overlapping request storm)
      expect(gatewayMocks.getCommandsCatalog).toHaveBeenCalledTimes(1);

      // Release stale RPC #1 -> MUST NOT regress rawCatalog to ["/early-only"] and MUST trigger 1 trailing refetch!
      await act(async () => {
        releaseFirst(staleFirst);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(result.current.catalog.rawCatalog).toBeNull();
      expect(gatewayMocks.getCommandsCatalog).toHaveBeenCalledTimes(2);

      // Now resolve trailing RPC #2 -> rawCatalog jumps straight to the fresh catalog
      await act(async () => {
        releaseSecond(freshSecond);
        await Promise.resolve();
        await Promise.resolve();
      });

      await waitFor(() =>
        expect(Object.keys(result.current.catalog.rawCatalog?.skills ?? {})).toEqual([
          "/early-only",
          "/external-after-focus",
        ]),
      );
      expect(gatewayMocks.getCommandsCatalog).toHaveBeenCalledTimes(2);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("drops a held focus commands.catalog response invalidated by a later focus burst and triggers 1 trailing refetch (R4 P1-1 second-held)", async () => {
    let now = 800_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      let releaseSecond!: (res: CommandsCatalogResult) => void;
      const initial = makeCatalog(["/two-only"]);
      const freshThird = makeCatalog(["/external-after-focus", "/two-only"]);

      gatewayMocks.getCommandsCatalog
        .mockResolvedValueOnce(initial)
        .mockImplementationOnce(
          () =>
            new Promise<CommandsCatalogResult>((resolve) => {
              releaseSecond = resolve;
            }),
        )
        .mockResolvedValueOnce(freshThird);

      transportMocks.fetchJSON
        .mockResolvedValueOnce([
          { name: "two-only", description: "Two", category: "data", enabled: true, provenance: "agent" },
        ])
        .mockResolvedValueOnce([
          { name: "two-only", description: "Two", category: "data", enabled: true, provenance: "agent" },
        ])
        .mockResolvedValueOnce([
          { name: "two-only", description: "Two", category: "data", enabled: true, provenance: "agent" },
          {
            name: "external-after-focus",
            description: "External import",
            category: "data",
            enabled: true,
            provenance: "agent",
          },
        ]);

      const qc = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: 30_000 } },
      });
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      );

      const { result } = renderHook(
        () => ({
          skills: useSkills("two"),
          catalog: useCommandsCatalog({ profile: "two" }),
        }),
        { wrapper },
      );

      await waitFor(() =>
        expect(Object.keys(result.current.catalog.rawCatalog?.skills ?? {})).toEqual(["/two-only"]),
      );

      // Focus #1 (before external import) starts RPC #2 which stays held
      now += CATALOG_FOCUS_REFETCH_MIN_GAP_MS + 200;
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await waitFor(() => expect(gatewayMocks.getCommandsCatalog).toHaveBeenCalledTimes(2));

      // External skill added; 2.2s later Focus #2 burst arrives while RPC #2 is still held
      now += CATALOG_FOCUS_REFETCH_MIN_GAP_MS + 200;
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      now += 40;
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await waitFor(() => expect(result.current.skills.data).toHaveLength(2));
      expect(gatewayMocks.getCommandsCatalog).toHaveBeenCalledTimes(2);

      // Release stale RPC #2 -> dropped + automatic trailing RPC #3 fetches fresh catalog
      await act(async () => {
        releaseSecond(initial);
        await Promise.resolve();
        await Promise.resolve();
      });

      await waitFor(() =>
        expect(Object.keys(result.current.catalog.rawCatalog?.skills ?? {})).toEqual([
          "/external-after-focus",
          "/two-only",
        ]),
      );
      expect(gatewayMocks.getCommandsCatalog).toHaveBeenCalledTimes(3);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("consumes gateway skills.changed notifications and schedules 1 coalesced trailing catalog refetch after throttle window (R4 P1-2)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(900_000);
    try {
      const staleCatalog = makeCatalog(["/classic-only"]);
      const rebuiltCatalog = makeCatalog(["/classic-only", "/external-after-focus"]);

      gatewayMocks.getCommandsCatalog
        .mockResolvedValueOnce(staleCatalog)
        .mockResolvedValueOnce(staleCatalog) // Core legacy stale-while-revalidate returns stale snapshot first
        .mockResolvedValueOnce(rebuiltCatalog); // Trailing refetch after skills.changed gets rebuilt snapshot

      const { result } = renderHook(() => useCommandsCatalog({ profile: "classic" }));

      // Flush initial rAF + RPC #1
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(Object.keys(result.current.rawCatalog?.skills ?? {})).toEqual(["/classic-only"]);
      expect(gatewayMocks.getCommandsCatalog).toHaveBeenCalledTimes(1);

      // Focus after 2.2s -> RPC #2 returns stale snapshot immediately
      await act(async () => {
        await vi.advanceTimersByTimeAsync(CATALOG_FOCUS_REFETCH_MIN_GAP_MS + 200);
        window.dispatchEvent(new Event("focus"));
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(gatewayMocks.getCommandsCatalog).toHaveBeenCalledTimes(2);
      expect(Object.keys(result.current.rawCatalog?.skills ?? {})).toEqual(["/classic-only"]);

      // 50ms later, Core broadcasts duplicate skills.changed notifications via GatewayClient
      const client = getGatewayClient() as unknown as {
        dispatchEventFrame: (params: Record<string, unknown>) => void;
      };
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
        client.dispatchEventFrame({ type: "skills.changed", payload: {} });
        client.dispatchEventFrame({ type: "skills.changed", payload: {} });
      });

      // Still inside 2s throttle window -> 0 extra RPCs yet
      await act(async () => {
        await vi.advanceTimersByTimeAsync(CATALOG_FOCUS_REFETCH_MIN_GAP_MS - 100);
      });
      expect(gatewayMocks.getCommandsCatalog).toHaveBeenCalledTimes(2);

      // Once 2s throttle window finishes -> exactly 1 coalesced refetch updates `/` menu without second focus!
      await act(async () => {
        await vi.advanceTimersByTimeAsync(150);
      });
      expect(gatewayMocks.getCommandsCatalog).toHaveBeenCalledTimes(3);
      expect(Object.keys(result.current.rawCatalog?.skills ?? {})).toEqual([
        "/classic-only",
        "/external-after-focus",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps normal fresh canonical focus to exactly 1 catalog RPC with no redundant trailing refresh", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(950_000);
    try {
      const initial = makeCatalog(["/fresh-only"]);
      const updated = makeCatalog(["/external-after-focus", "/fresh-only"]);

      gatewayMocks.getCommandsCatalog
        .mockResolvedValueOnce(initial)
        .mockResolvedValueOnce(updated);

      transportMocks.fetchJSON
        .mockResolvedValueOnce([
          { name: "fresh-only", description: "Fresh", category: "data", enabled: true, provenance: "agent" },
        ])
        .mockResolvedValueOnce([
          { name: "fresh-only", description: "Fresh", category: "data", enabled: true, provenance: "agent" },
          {
            name: "external-after-focus",
            description: "External import",
            category: "data",
            enabled: true,
            provenance: "agent",
          },
        ]);

      const qc = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: 30_000 } },
      });
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      );

      const { result } = renderHook(
        () => ({
          skills: useSkills("fresh"),
          catalog: useCommandsCatalog({ profile: "fresh" }),
        }),
        { wrapper },
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(Object.keys(result.current.catalog.rawCatalog?.skills ?? {})).toEqual(["/fresh-only"]);
      expect(gatewayMocks.getCommandsCatalog).toHaveBeenCalledTimes(1);

      // Focus burst after 2.2s -> 1 GET + 1 fresh catalog RPC; waiting 2.5s triggers 0 extra RPCs
      await act(async () => {
        await vi.advanceTimersByTimeAsync(CATALOG_FOCUS_REFETCH_MIN_GAP_MS + 200);
        window.dispatchEvent(new Event("focus"));
        await vi.advanceTimersByTimeAsync(40);
        window.dispatchEvent(new Event("focus"));
        await vi.advanceTimersByTimeAsync(40);
        window.dispatchEvent(new Event("focus"));
        await vi.advanceTimersByTimeAsync(2_500);
      });

      expect(Object.keys(result.current.catalog.rawCatalog?.skills ?? {})).toEqual([
        "/external-after-focus",
        "/fresh-only",
      ]);
      expect(gatewayMocks.getCommandsCatalog).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("H278: ensureSynced joins/starts a single initial commands.catalog RPC and reports synced state cleanly", async () => {
    let resolveCatalog!: (res: CommandsCatalogResult) => void;
    const oldKernelCatalog = makeCatalog([]);
    gatewayMocks.getCommandsCatalog.mockImplementationOnce(
      () =>
        new Promise<CommandsCatalogResult>((resolve) => {
          resolveCatalog = resolve;
        }),
    );

    const { result } = renderHook(() => useCommandsCatalog({ profile: "cold-sync" }));
    expect(result.current.synced).toBe(false);
    expect(result.current.rawCatalog).toBeNull();

    // Calling ensureSynced before rAF fires starts exactly one RPC and resolves when it settles.
    const syncPromise = result.current.ensureSynced(1_000);
    expect(gatewayMocks.getCommandsCatalog).toHaveBeenCalledTimes(1);

    // Second concurrent call shares the exact same in-flight RPC.
    const secondSyncPromise = result.current.ensureSynced(1_000);
    expect(gatewayMocks.getCommandsCatalog).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveCatalog(oldKernelCatalog);
      await Promise.resolve();
    });

    const [firstRes, secondRes] = await Promise.all([syncPromise, secondSyncPromise]);
    expect(firstRes.synced).toBe(true);
    expect(firstRes.rawCatalog).toEqual(oldKernelCatalog);
    expect(firstRes.commands.some((entry) => entry.token === "swarm")).toBe(false);
    expect(secondRes.synced).toBe(true);
    expect(secondRes.rawCatalog).toEqual(oldKernelCatalog);
    await waitFor(() => expect(result.current.synced).toBe(true));
    expect(gatewayMocks.getCommandsCatalog).toHaveBeenCalledTimes(1);
  });

  it("H278: ensureSynced resolves conservatively with rawCatalog=null on short timeout and recovers when gateway opens in time", async () => {
    vi.useFakeTimers();
    try {
      gatewayMocks.connectionState = "closed";
      const { result, rerender } = renderHook(() => useCommandsCatalog({ profile: "cold-timeout" }));

      // Timeout while gateway stays closed -> returns synced=false, rawCatalog=null.
      const timedOutPromise = result.current.ensureSynced(120);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(130);
      });
      const timedOut = await timedOutPromise;
      expect(timedOut.synced).toBe(false);
      expect(timedOut.rawCatalog).toBeNull();

      // Now gateway opens while a new ensureSynced wait is active -> resolves with remote catalog.
      const newKernelCatalog: CommandsCatalogResult = {
        ...makeCatalog([]),
        pairs: [
          ["/new", "Start new"],
          ["/swarm", "Swarm mode"],
        ],
        canon: { "/sw": "/swarm" },
        commands: {
          "/new": { desktop: null, slash_exec: true },
          "/swarm": { desktop: null, slash_exec: true },
        },
        categories: [
          {
            name: "Session",
            pairs: [
              ["/new", "Start new"],
              ["/swarm", "Swarm mode"],
            ],
          },
        ],
      };
      gatewayMocks.getCommandsCatalog.mockResolvedValueOnce(newKernelCatalog);

      const waitForOpenPromise = result.current.ensureSynced(500);
      gatewayMocks.connectionState = "open";
      rerender();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      const opened = await waitForOpenPromise;
      expect(opened.synced).toBe(true);
      expect(opened.rawCatalog).toEqual(newKernelCatalog);
      expect(opened.commands.some((entry) => entry.token === "swarm")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("H278 P1-1: never locks 60s negative cache on transient failure and re-probes immediately after closed -> open reconnect", async () => {
    const newKernelCatalog: CommandsCatalogResult = {
      ...makeCatalog([]),
      pairs: [
        ["/new", "Start new"],
        ["/swarm", "Swarm mode"],
      ],
      canon: { "/sw": "/swarm" },
      commands: {
        "/new": { desktop: null, slash_exec: true },
        "/swarm": { desktop: null, slash_exec: true },
      },
      categories: [
        {
          name: "Session",
          pairs: [
            ["/new", "Start new"],
            ["/swarm", "Swarm mode"],
          ],
        },
      ],
    };

    // 1. Transient failure (disconnect/timeout) must NOT lock synced=true or 60s null cache.
    gatewayMocks.getCommandsCatalog
      .mockRejectedValueOnce(new Error("gateway disconnected"))
      .mockResolvedValueOnce(newKernelCatalog);

    const { result, rerender } = renderHook(() => useCommandsCatalog({ profile: "transient-retry" }));
    const first = await result.current.ensureSynced(500);
    expect(first.rawCatalog).toBeNull();
    expect(first.synced).toBe(false);
    expect(result.current.synced).toBe(false);

    // Gateway reconnects (closed -> open) within <1s -> immediately fetches new kernel catalog.
    gatewayMocks.connectionState = "closed";
    rerender();
    gatewayMocks.connectionState = "open";
    rerender();

    await waitFor(() => expect(result.current.rawCatalog).toEqual(newKernelCatalog));
    expect(result.current.synced).toBe(true);
    expect(result.current.commands.some((entry) => entry.token === "swarm")).toBe(true);
    expect(gatewayMocks.getCommandsCatalog).toHaveBeenCalledTimes(2);
  });

  it("H278 P1-1: clears permanent -32601 negative cache on closed -> open reconnect so upgraded kernels self-heal immediately", async () => {
    const notFound = Object.assign(new Error("Method not found: commands.catalog"), { code: -32601 });
    const newKernelCatalog: CommandsCatalogResult = {
      ...makeCatalog([]),
      pairs: [
        ["/new", "Start new"],
        ["/swarm", "Swarm mode"],
      ],
      canon: { "/sw": "/swarm" },
      commands: {
        "/new": { desktop: null, slash_exec: true },
        "/swarm": { desktop: null, slash_exec: true },
      },
      categories: [{ name: "Session", pairs: [["/new", "Start new"], ["/swarm", "Swarm mode"]] }],
    };

    gatewayMocks.getCommandsCatalog
      .mockRejectedValueOnce(notFound)
      .mockResolvedValueOnce(newKernelCatalog);

    const { result, rerender } = renderHook(() => useCommandsCatalog({ profile: "legacy-upgrade" }));
    const first = await result.current.ensureSynced(500);
    expect(first.rawCatalog).toBeNull();
    expect(first.synced).toBe(true);
    // Same connection: negative cache avoids redundant RPC spam.
    const cachedSecond = await result.current.ensureSynced(500);
    expect(cachedSecond.synced).toBe(true);
    expect(gatewayMocks.getCommandsCatalog).toHaveBeenCalledTimes(1);

    // Reconnect (closed -> open): negative null cache is cleared and new kernel catalog is fetched.
    gatewayMocks.connectionState = "closed";
    rerender();
    gatewayMocks.connectionState = "open";
    rerender();

    await waitFor(() => expect(result.current.rawCatalog).toEqual(newKernelCatalog));
    expect(result.current.synced).toBe(true);
    expect(gatewayMocks.getCommandsCatalog).toHaveBeenCalledTimes(2);
  });

  it("H278 P2-3: does not leak inFlightPromiseByKey when getCommandsCatalog throws synchronously", async () => {
    const recoveredCatalog = makeCatalog(["/recovered"]);
    gatewayMocks.getCommandsCatalog
      .mockImplementationOnce(() => {
        throw new Error("sync transport boom");
      })
      .mockResolvedValueOnce(recoveredCatalog);

    const { result } = renderHook(() => useCommandsCatalog({ profile: "sync-throw" }));
    const first = await result.current.ensureSynced(500);
    expect(first.rawCatalog).toBeNull();
    expect(first.synced).toBe(false);

    // Subsequent ensureSynced must not be stuck on a leaked settled in-flight entry.
    const second = await result.current.ensureSynced(500);
    expect(second.synced).toBe(true);
    expect(second.rawCatalog).toEqual(recoveredCatalog);
    expect(gatewayMocks.getCommandsCatalog).toHaveBeenCalledTimes(2);
  });
});
