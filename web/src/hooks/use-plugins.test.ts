// @vitest-environment jsdom
import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activeProfileAtom } from "@/stores/ui";
import {
  detectScanBlockFromHttpError,
  extractPluginErrorDetail,
  isUnsupportedPluginEndpointError,
  pluginApiPath,
  useInstallPlugin,
  usePluginAutoUpdate,
  usePluginsCatalog,
  usePluginsHub,
  useRemovePlugin,
  useRescanPlugins,
  useSetPluginAutoUpdate,
  useTogglePluginEnabled,
  useUpdateAllPlugins,
  useUpdatePlugin,
} from "./use-plugins";

const transportMocks = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  putJSON: vi.fn(),
  deleteJSON: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: (...args: unknown[]) => transportMocks.fetchJSON(...args),
  postJSON: (...args: unknown[]) => transportMocks.postJSON(...args),
  putJSON: (...args: unknown[]) => transportMocks.putJSON(...args),
  deleteJSON: (...args: unknown[]) => transportMocks.deleteJSON(...args),
}));

function makeWrapper(profile = "default") {
  const store = createStore();
  store.set(activeProfileAtom, profile);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
  const Wrapper = ({ children }: { children: ReactNode }) =>
    createElement(
      JotaiProvider,
      { store },
      createElement(QueryClientProvider, { client: qc }, children),
    );
  return { Wrapper, qc, store, invalidateSpy };
}

describe("use-plugins helpers and Core cn.17 endpoint contracts", () => {
  beforeEach(() => {
    transportMocks.fetchJSON.mockReset();
    transportMocks.postJSON.mockReset();
    transportMocks.putJSON.mockReset();
    transportMocks.deleteJSON.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("encodes nested plugin keys segment-by-segment for FastAPI {name:path}", () => {
    expect(pluginApiPath("kanban")).toBe("kanban");
    expect(pluginApiPath("web/firecrawl")).toBe("web/firecrawl");
    expect(pluginApiPath("team/my plugin")).toBe("team/my%20plugin");
    expect(pluginApiPath("/web/firecrawl/")).toBe("web/firecrawl");
  });

  it("detects unsupported 404/405/501 responses for older external Core degradation", () => {
    expect(isUnsupportedPluginEndpointError(new Error('HTTP 404: {"detail":"Not Found"}'))).toBe(true);
    expect(isUnsupportedPluginEndpointError(new Error("HTTP 405: Method Not Allowed"))).toBe(true);
    expect(isUnsupportedPluginEndpointError(new Error("HTTP 501: Not Implemented"))).toBe(true);
    expect(isUnsupportedPluginEndpointError(new Error('HTTP 400: {"detail":"Invalid"}'))).toBe(false);
    expect(isUnsupportedPluginEndpointError(new Error("HTTP 500: Internal Error"))).toBe(false);
  });

  it("extracts readable error details and detects cn.17 install HTTP 400 scan blocks", () => {
    expect(
      extractPluginErrorDetail(new Error('HTTP 400: {"detail":"当前版本只支持预装插件"}')),
    ).toBe("当前版本只支持预装插件");
    expect(extractPluginErrorDetail(new Error("HTTP 500: Server failed"))).toBe("Server failed");

    const cautionErr = new Error(
      'HTTP 400: {"detail":"Security scan blocked plugin install: Caution verdict requires confirmation\\n\\n[CAUTION] helper.py:12 dynamic eval"}',
    );
    expect(detectScanBlockFromHttpError(cautionErr)).toMatchObject({
      verdict: "caution",
      detail: expect.stringContaining("helper.py:12"),
    });

    const dangerousErr = new Error(
      'HTTP 400: {"detail":"Security scan blocked plugin install: Dangerous verdict always blocked"}',
    );
    expect(detectScanBlockFromHttpError(dangerousErr)).toMatchObject({
      verdict: "dangerous",
    });

    // P2-3: word "dangerous" inside scanned code snippet must NOT misclassify a caution verdict
    const cautionWithDangerousWord = new Error(
      'HTTP 400: {"detail":"Security scan blocked plugin install: Caution verdict requires confirmation\\n\\nhelper.py:8 avoid dangerous eval()"}',
    );
    expect(detectScanBlockFromHttpError(cautionWithDangerousWord)).toMatchObject({
      verdict: "caution",
    });

    expect(
      detectScanBlockFromHttpError(new Error('HTTP 400: {"detail":"Plugin already exists"}')),
    ).toBeNull();
  });

  it("fetches plugins hub with profile scope, catalog, and auto-update state", async () => {
    transportMocks.fetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/dashboard/plugins/hub")) {
        return { plugins: [], orphan_dashboard_plugins: [] };
      }
      if (path === "/api/dashboard/plugins/catalog") {
        return { entries: [], removed: [], generated_at: "2026-12-29T00:00:00Z" };
      }
      if (path === "/api/dashboard/plugins/auto-update") {
        return { auto_apply: true, check_hours: 12 };
      }
      throw new Error(`Unexpected GET ${path}`);
    });

    const { Wrapper } = makeWrapper("work");
    const hubHook = renderHook(() => usePluginsHub(), { wrapper: Wrapper });
    const catalogHook = renderHook(() => usePluginsCatalog(), { wrapper: Wrapper });
    const autoHook = renderHook(() => usePluginAutoUpdate(), { wrapper: Wrapper });

    await waitFor(() => expect(hubHook.result.current.isSuccess).toBe(true));
    await waitFor(() => expect(catalogHook.result.current.isSuccess).toBe(true));
    await waitFor(() => expect(autoHook.result.current.isSuccess).toBe(true));

    expect(transportMocks.fetchJSON).toHaveBeenCalledWith(
      "/api/dashboard/plugins/hub?profile=work",
      expect.any(Object),
      expect.any(Object),
    );
    expect(transportMocks.fetchJSON).toHaveBeenCalledWith(
      "/api/dashboard/plugins/catalog",
      expect.any(Object),
      expect.any(Object),
    );
    expect(transportMocks.fetchJSON).toHaveBeenCalledWith(
      "/api/dashboard/plugins/auto-update",
      expect.any(Object),
      expect.any(Object),
    );
    expect(autoHook.result.current.data).toEqual({ auto_apply: true, check_hours: 12 });
  });

  it("isolates catalog and auto-update query keys per active profile (P1-4)", async () => {
    let activeProfile = "default";
    transportMocks.fetchJSON.mockImplementation(async (path: string) => {
      if (path === "/api/dashboard/plugins/catalog") {
        return {
          entries: [
            {
              name: `entry-${activeProfile}`,
              title: `Entry ${activeProfile}`,
              description: "desc",
              repo: "https://github.com/example/p",
              sha: "1111111111111111111111111111111111111111",
              sha_short: "1111111",
              tier: "official",
              category: "tools",
              maintainer: "team",
              requires_hermes: "",
              subdir: "",
              docs_url: "",
              version: "1.0.0",
              image: "",
              screenshots: [],
              platforms: [],
              capabilities: {
                provides_tools: [],
                provides_hooks: [],
                provides_middleware: [],
                provides_commands: [],
                requires_env: [],
              },
              known_issues: [],
              capability_summary: "",
              installed: activeProfile === "work",
              installed_sha: activeProfile === "work" ? "1111111111111111111111111111111111111111" : null,
              update_available: false,
              runtime_status: activeProfile === "work" ? "enabled" : null,
            },
          ],
          removed: [],
          generated_at: "2026-12-29T00:00:00Z",
        };
      }
      if (path === "/api/dashboard/plugins/auto-update") {
        return { auto_apply: activeProfile === "work", check_hours: activeProfile === "work" ? 6 : 24 };
      }
      throw new Error(`Unexpected GET ${path}`);
    });

    const { Wrapper, qc, store } = makeWrapper("default");
    const hook = renderHook(
      () => ({
        catalog: usePluginsCatalog(),
        autoUpdate: usePluginAutoUpdate(),
      }),
      { wrapper: Wrapper },
    );

    await waitFor(() => expect(hook.result.current.catalog.isSuccess).toBe(true));
    await waitFor(() => expect(hook.result.current.autoUpdate.isSuccess).toBe(true));
    expect(hook.result.current.catalog.data?.entries[0]?.name).toBe("entry-default");
    expect(hook.result.current.autoUpdate.data?.auto_apply).toBe(false);

    // Switching active profile must NOT reuse the previous profile's cached catalog / auto-update
    activeProfile = "work";
    act(() => {
      store.set(activeProfileAtom, "work");
    });

    await waitFor(() =>
      expect(hook.result.current.catalog.data?.entries[0]?.name).toBe("entry-work"),
    );
    await waitFor(() => expect(hook.result.current.autoUpdate.data?.auto_apply).toBe(true));

    expect(qc.getQueryData(["plugins-catalog", "default"])).toBeDefined();
    expect(qc.getQueryData(["plugins-catalog", "work"])).toBeDefined();
    expect(qc.getQueryData(["plugins-auto-update", "default"])).toEqual({
      auto_apply: false,
      check_hours: 24,
    });
    expect(qc.getQueryData(["plugins-auto-update", "work"])).toEqual({
      auto_apply: true,
      check_hours: 6,
    });
  });

  it("executes enable/disable, install, update, update-all, delete, auto-update, and rescan mutations", async () => {
    const { Wrapper, invalidateSpy } = makeWrapper("default");
    transportMocks.fetchJSON.mockResolvedValue({ ok: true, count: 4 });

    transportMocks.postJSON.mockResolvedValueOnce({ ok: true, name: "web/firecrawl", restart_required: false });
    const toggleHook = renderHook(() => useTogglePluginEnabled(), { wrapper: Wrapper });
    await act(async () => {
      await toggleHook.result.current.mutateAsync({ name: "web/firecrawl", enabled: true });
    });
    expect(transportMocks.postJSON).toHaveBeenLastCalledWith(
      "/api/dashboard/agent-plugins/web/firecrawl/enable",
      {},
      expect.any(Object),
    );

    transportMocks.postJSON.mockResolvedValueOnce({ ok: true, name: "web/firecrawl", restart_required: true });
    await act(async () => {
      await toggleHook.result.current.mutateAsync({ name: "web/firecrawl", enabled: false });
    });
    expect(transportMocks.postJSON).toHaveBeenLastCalledWith(
      "/api/dashboard/agent-plugins/web/firecrawl/disable",
      {},
      expect.any(Object),
    );

    transportMocks.postJSON.mockResolvedValueOnce({ ok: true, plugin_name: "alpha", enabled: true });
    const installHook = renderHook(() => useInstallPlugin(), { wrapper: Wrapper });
    await act(async () => {
      await installHook.result.current.mutateAsync({
        identifier: "",
        catalog_name: "alpha-plugin",
        enable: true,
      });
    });
    expect(transportMocks.postJSON).toHaveBeenLastCalledWith(
      "/api/dashboard/agent-plugins/install",
      { identifier: "", catalog_name: "alpha-plugin", enable: true },
      expect.any(Object),
    );

    transportMocks.postJSON.mockResolvedValueOnce({ ok: true, name: "alpha", unchanged: false });
    const updateHook = renderHook(() => useUpdatePlugin(), { wrapper: Wrapper });
    await act(async () => {
      await updateHook.result.current.mutateAsync({
        name: "alpha",
        accept_capabilities: true,
        force: false,
      });
    });
    expect(transportMocks.postJSON).toHaveBeenLastCalledWith(
      "/api/dashboard/agent-plugins/alpha/update",
      { accept_capabilities: true, force: false },
      expect.any(Object),
    );

    transportMocks.postJSON.mockResolvedValueOnce({ results: [], skipped: [], current: 1 });
    const updateAllHook = renderHook(() => useUpdateAllPlugins(), { wrapper: Wrapper });
    await act(async () => {
      await updateAllHook.result.current.mutateAsync();
    });
    expect(transportMocks.postJSON).toHaveBeenLastCalledWith(
      "/api/dashboard/agent-plugins/update-all",
      {},
      expect.any(Object),
    );

    transportMocks.deleteJSON.mockResolvedValueOnce({ ok: true, name: "alpha" });
    const removeHook = renderHook(() => useRemovePlugin(), { wrapper: Wrapper });
    await act(async () => {
      await removeHook.result.current.mutateAsync("alpha");
    });
    expect(transportMocks.deleteJSON).toHaveBeenLastCalledWith(
      "/api/dashboard/agent-plugins/alpha",
      undefined,
      expect.any(Object),
    );

    transportMocks.putJSON.mockResolvedValueOnce({ auto_apply: true, check_hours: 24 });
    const setAutoHook = renderHook(() => useSetPluginAutoUpdate(), { wrapper: Wrapper });
    await act(async () => {
      await setAutoHook.result.current.mutateAsync(true);
    });
    expect(transportMocks.putJSON).toHaveBeenLastCalledWith(
      "/api/dashboard/plugins/auto-update",
      { enabled: true },
      expect.any(Object),
    );

    transportMocks.fetchJSON.mockResolvedValueOnce({ ok: true, count: 4 });
    const rescanHook = renderHook(() => useRescanPlugins(), { wrapper: Wrapper });
    await act(async () => {
      await rescanHook.result.current.mutateAsync();
    });
    expect(transportMocks.fetchJSON).toHaveBeenLastCalledWith(
      "/api/dashboard/plugins/rescan",
      undefined,
      expect.any(Object),
    );

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["plugins-hub"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["plugins-catalog"] });
  });
});
