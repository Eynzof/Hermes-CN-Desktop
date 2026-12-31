// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchJSON, postJSON, putJSON } from "@/lib/transport";
import { advanceProfileSwitchGeneration } from "@/lib/session-profile";
import {
  WIKI_MEMORY_PLUGIN_ID,
  WIKI_MEMORY_PROVIDER_ID,
  buildBuiltinMemoryRestoreConfigPatch,
  buildWikiActivationConfigPatch,
  computeWikiMemoryAvailability,
  saveBuiltinMemoryRestoreConfig,
  saveWikiActivationConfig,
} from "./use-wiki-memory";
import {
  ExternalMemoryTakeoverBanner,
  MemoryRollbackWarningBanner,
  setMemoryRollbackWarningAtom,
} from "@/components/memory/external-memory-takeover-banner";
import { getDefaultStore } from "jotai";
import { isMemoryProviderSupported, memoryProvidersForKernel } from "@/lib/memory-provider-support";
import { getMemoryBackendMeta } from "@/components/memory/memory-backend-utils";

const uiLockMock = vi.hoisted(() => ({ locked: false }));
vi.mock("@/lib/ui-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ui-store")>();
  return {
    ...actual,
    isProfileAuthorityLocked: () => uiLockMock.locked,
  };
});

vi.mock("@/lib/transport", () => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  putJSON: vi.fn(),
  isHttpStatus: (err: unknown, status: number) =>
    typeof err === "object" && err !== null && (err as { status?: number }).status === status,
  raceAbort: vi.fn(),
}));

const mockFetchJSON = vi.mocked(fetchJSON);
const mockPostJSON = vi.mocked(postJSON);
const mockPutJSON = vi.mocked(putJSON);

function installDefaultMocks() {
  mockFetchJSON.mockReset().mockImplementation(async (url: string) => {
    if (String(url).startsWith("/api/dashboard/plugins/hub")) {
      return { plugins: [{ name: "wander_wiki" }] } as never;
    }
    if (String(url).startsWith("/api/memory")) {
      return {
        active: "",
        providers: [
          { name: "wander_memory_core", available: true, configured: true },
          { name: "openviking", available: true, configured: false },
        ],
      } as never;
    }
    return { plugins: { enabled: ["kanban", "voice"] } } as never;
  });
  mockPostJSON.mockReset().mockResolvedValue({ ok: true, written: 0, writtenBack: false, provider: "" } as never);
  mockPutJSON.mockReset().mockResolvedValue({ ok: true });
}

beforeEach(() => {
  uiLockMock.locked = false;
  installDefaultMocks();
});

afterEach(() => {
  getDefaultStore().set(setMemoryRollbackWarningAtom, { profile: "default", warning: null });
  cleanup();
});

describe("Graph memory atomic switch, durable rollback, authority lock & dynamic provider support", () => {
  it("builds atomic 3-key activation patch and adds wiki plugin without duplicates when installed", () => {
    expect(buildWikiActivationConfigPatch()).toEqual({
      memory: {
        provider: WIKI_MEMORY_PROVIDER_ID,
        memory_enabled: false,
        user_profile_enabled: false,
      },
    });

    expect(
      buildWikiActivationConfigPatch({
        currentPluginsEnabled: ["kanban"],
        includeWikiPlugin: true,
      }),
    ).toEqual({
      memory: {
        provider: WIKI_MEMORY_PROVIDER_ID,
        memory_enabled: false,
        user_profile_enabled: false,
      },
      plugins: {
        enabled: ["kanban", WIKI_MEMORY_PLUGIN_ID],
      },
    });

    expect(
      buildWikiActivationConfigPatch({
        currentPluginsEnabled: [WIKI_MEMORY_PLUGIN_ID],
        includeWikiPlugin: true,
      }),
    ).toEqual({
      memory: {
        provider: WIKI_MEMORY_PROVIDER_ID,
        memory_enabled: false,
        user_profile_enabled: false,
      },
      plugins: {
        enabled: [WIKI_MEMORY_PLUGIN_ID],
      },
    });
  });

  it("builds atomic 1-click rollback patch restoring built-in memory flags", () => {
    expect(buildBuiltinMemoryRestoreConfigPatch()).toEqual({
      memory: {
        provider: "",
        memory_enabled: true,
        user_profile_enabled: true,
      },
    });
  });

  it("P1-1 & P1-2: verifies provider availability, merges live plugins, rechecks lock/generation before PUT, and uses durable /v1/rollback", async () => {
    await saveWikiActivationConfig(
      { currentPluginsEnabled: ["stale-only"], includeWikiPlugin: true },
      "work",
    );
    expect(mockFetchJSON).toHaveBeenCalledWith("/api/config?profile=work", {}, expect.anything());
    expect(mockFetchJSON).toHaveBeenCalledWith(
      "/api/dashboard/plugins/hub?profile=work",
      {},
      expect.anything(),
    );
    // P0-5: Must call real Core GET /api/memory, NEVER /api/memory/providers (404 on Core)
    expect(mockFetchJSON).toHaveBeenCalledWith(
      "/api/memory?profile=work",
      {},
      expect.anything(),
    );
    expect(
      mockFetchJSON.mock.calls.some(([u]) => String(u).startsWith("/api/memory/providers")),
    ).toBe(false);
    expect(mockPutJSON).toHaveBeenCalledWith(
      "/api/config?profile=work",
      {
        config: {
          memory: {
            provider: "wander_memory_core",
            memory_enabled: false,
            user_profile_enabled: false,
          },
          plugins: { enabled: ["kanban", "voice", "wander_wiki"] },
        },
      },
      expect.anything(),
    );

    // P1-1: Missing or unavailable provider blocks activation before disabling MEMORY.md
    mockPutJSON.mockClear();
    mockFetchJSON.mockImplementation(async (url: string) => {
      if (String(url).startsWith("/api/memory")) {
        return { active: "", providers: [{ name: "openviking", available: true }] } as never;
      }
      if (String(url).startsWith("/api/dashboard/plugins/hub")) {
        return { plugins: [{ name: "wander_wiki" }] } as never;
      }
      return { plugins: { enabled: ["kanban"] } } as never;
    });
    await expect(saveWikiActivationConfig({}, "work")).rejects.toThrow("未检测到可用的个人记忆星图后端");
    expect(mockPutJSON).not.toHaveBeenCalled();

    // Fail-closed on config fetch error
    installDefaultMocks();
    mockFetchJSON.mockImplementationOnce(async (url: string) => {
      if (String(url).startsWith("/api/config")) throw new Error("network down");
      return { plugins: [{ name: "wander_wiki" }] } as never;
    });
    await expect(saveWikiActivationConfig({ includeWikiPlugin: true }, "work")).rejects.toThrow(
      "无法读取当前档案的最新插件配置",
    );
    expect(mockPutJSON).not.toHaveBeenCalled();

    // Fail-closed when live plugins hub fetch fails
    installDefaultMocks();
    mockFetchJSON.mockImplementation(async (url: string) => {
      if (String(url).startsWith("/api/dashboard/plugins/hub")) throw new Error("hub unavailable");
      if (String(url).startsWith("/api/memory")) {
        return { active: "", providers: [{ name: "wander_memory_core", available: true }] } as never;
      }
      return { plugins: { enabled: ["kanban", "voice"] } } as never;
    });
    await expect(saveWikiActivationConfig({}, "work")).rejects.toThrow("无法读取当前档案的插件清单");
    expect(mockPutJSON).not.toHaveBeenCalled();

    // P1-2: If authority lock engages OR profile generation advances during async fetch, abort before PUT
    installDefaultMocks();
    mockFetchJSON.mockImplementation(async (url: string) => {
      if (String(url).startsWith("/api/memory")) {
        advanceProfileSwitchGeneration();
        return { active: "", providers: [{ name: "wander_memory_core", available: true }] } as never;
      }
      if (String(url).startsWith("/api/dashboard/plugins/hub")) {
        return { plugins: [{ name: "wander_wiki" }] } as never;
      }
      return { plugins: { enabled: ["kanban"] } } as never;
    });
    await expect(saveWikiActivationConfig({}, "work")).rejects.toThrow("操作期间档案已切换");
    expect(mockPutJSON).not.toHaveBeenCalled();

    // Authority lock blocks both activation and rollback immediately
    installDefaultMocks();
    uiLockMock.locked = true;
    await expect(saveWikiActivationConfig({}, "work")).rejects.toThrow(/锁定|未就绪|拒绝/);
    await expect(saveBuiltinMemoryRestoreConfig("work")).rejects.toThrow(/锁定|未就绪|拒绝/);
    expect(mockPutJSON).not.toHaveBeenCalled();
    expect(mockPostJSON).not.toHaveBeenCalled();
    uiLockMock.locked = false;

    // P1-1: Durable rollback calls POST /v1/rollback first (writes opt_out.json) and returns optOutPersisted=true
    const durableRes = await saveBuiltinMemoryRestoreConfig("work", { activeProvider: WIKI_MEMORY_PROVIDER_ID });
    expect(durableRes).toEqual({ ok: true, optOutPersisted: true });
    expect(mockPostJSON).toHaveBeenCalledWith(
      "/api/plugins/wander_wiki/v1/rollback?profile=work",
      { writeBackSummary: false },
    );
    expect(mockPutJSON).not.toHaveBeenCalled();

    // P1-1: When /v1/rollback fails (404/500), falls back to PUT /api/config AND reports optOutPersisted=false
    mockPostJSON.mockRejectedValueOnce(Object.assign(new Error("Not Found"), { status: 404 }));
    const fallbackRes = await saveBuiltinMemoryRestoreConfig("work", { activeProvider: WIKI_MEMORY_PROVIDER_ID });
    expect(fallbackRes).toEqual({ ok: true, optOutPersisted: false });
    expect(mockPutJSON).toHaveBeenCalledWith(
      "/api/config?profile=work",
      {
        config: {
          memory: {
            provider: "",
            memory_enabled: true,
            user_profile_enabled: true,
          },
        },
      },
      expect.anything(),
    );

    // P1-2: Restoring another provider (e.g. openviking) NEVER calls wiki /v1/rollback!
    mockPostJSON.mockClear();
    mockPutJSON.mockClear();
    const otherRes = await saveBuiltinMemoryRestoreConfig("work", { activeProvider: "openviking" });
    expect(otherRes).toEqual({ ok: true, optOutPersisted: true });
    expect(mockPostJSON).not.toHaveBeenCalled();
    expect(mockPutJSON).toHaveBeenCalledWith(
      "/api/config?profile=work",
      {
        config: {
          memory: {
            provider: "",
            memory_enabled: true,
            user_profile_enabled: true,
          },
        },
      },
      expect.anything(),
    );
  });

  it("keeps wander_memory_core visible on 0.23+ kernels while D-0061 still hides hindsight", () => {
    expect(isMemoryProviderSupported("wander_memory_core", "0.23.6")).toBe(true);
    expect(isMemoryProviderSupported("hindsight", "0.23.6")).toBe(false);
    expect(
      memoryProvidersForKernel("0.23.6", ["openviking", "hindsight", "wander_memory_core"]),
    ).toEqual(["openviking", "wander_memory_core"]);
    expect(getMemoryBackendMeta("wander_memory_core").label).toBe("Wander Memory（个人记忆星图）");
  });

  it("computes availability and renders takeover banner with star-map jump and durable 1-click restore", async () => {
    expect(computeWikiMemoryAvailability({ memory: { provider: "wander_memory_core" } }).enabled).toBe(true);
    expect(computeWikiMemoryAvailability({ plugins: { enabled: ["wander_wiki"] } }).enabled).toBe(true);
    expect(computeWikiMemoryAvailability({}, "", ["wander_wiki"]).wikiPluginInstalled).toBe(true);
    expect(computeWikiMemoryAvailability({}, "", ["wander_wiki"]).enabled).toBe(false);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <MemoryRollbackWarningBanner profile="default" />
          <ExternalMemoryTakeoverBanner profile="default" activeProvider="wander_memory_core" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByTestId("external-memory-takeover-banner").textContent).toContain(
      "当前已由 Wander Memory（个人记忆星图）接管",
    );
    const wikiLink = screen.getByTestId("takeover-banner-wiki-link");
    expect(wikiLink.getAttribute("href")).toBe("/wiki");
    expect(wikiLink.className).toBeTruthy();

    fireEvent.click(screen.getByTestId("takeover-banner-restore-btn"));
    await waitFor(() =>
      expect(mockPostJSON).toHaveBeenCalledWith(
        "/api/plugins/wander_wiki/v1/rollback",
        { writeBackSummary: false },
      ),
    );

    // P1-1: Banner warns visibly when durable rollback fails and falls back to /api/config
    mockPostJSON.mockRejectedValueOnce(Object.assign(new Error("500"), { status: 500 }));
    fireEvent.click(screen.getByTestId("takeover-banner-restore-btn"));
    const warn = await screen.findByRole("alert");
    expect(warn.textContent).toContain("未能持久化退出标记");

    // P1-2: OpenViking takeover banner restores via /api/config ONLY without touching wiki /v1/rollback
    cleanup();
    mockPostJSON.mockClear();
    mockPutJSON.mockClear();
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ExternalMemoryTakeoverBanner profile="default" activeProvider="openviking" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByTestId("takeover-banner-restore-btn"));
    await waitFor(() => expect(mockPutJSON).toHaveBeenCalledTimes(1));
    expect(mockPostJSON).not.toHaveBeenCalled();
  });
});
