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
  vi.clearAllMocks();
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
});
