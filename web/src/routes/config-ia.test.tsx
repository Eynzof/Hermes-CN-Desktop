// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routeKeyForPath } from "@/lib/route-preload";
import {
  AUXILIARY_OWNED_TASKS,
  buildOwnedAuxiliaryResetPatch,
} from "@/lib/auxiliary-config";
import { AGENTKEY_REFERRAL_URL } from "@/components/settings/toolset-shared";
import { CapabilitiesRoute } from "./capabilities";
import { ModelsRoute } from "./models";
import { ModelsAuxiliaryRoute } from "./models-auxiliary";
import { ModelsMoaRoute } from "./models-moa";
import { WebSearchRoute } from "./web-search";
import { EnvVarsSection } from "./env-vars";
import { AdvancedRoute } from "./advanced";
import { MemoryRoute } from "./memory";
import { MemoryBridgeRoute } from "./memory-bridge";
import { ExternalMemoryRoute } from "./external-memory";

const patchConfigMock = vi.fn().mockResolvedValue({ ok: true });
const selectProviderMock = vi.fn().mockResolvedValue({ ok: true });
const deleteEnvMock = vi.fn().mockResolvedValue({ ok: true });
const reportPromoClickMock = vi.fn();
const openExternalUrlMock = vi.fn();

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

vi.mock("@/hooks/use-config", () => ({
  useConfig: () => ({
    data: {
      model: { provider: "deepseek", default: "deepseek-chat" },
      memory: { memory_enabled: true, user_profile_enabled: true },
      agent: { image_input_mode: "auto" },
      auxiliary: {
        vision: { provider: "alibaba", model: "qwen-vl-max" },
        web_extract: { provider: "gemini", model: "gemini-4-carbon" },
        compression: { provider: "deepseek", model: "deepseek-chat" },
        title_generation: { provider: "deepseek", model: "deepseek-chat" },
      },
      web: { keyless_fallback: false, keyless_rescue: true, cache_enabled: true, extract_char_limit: 24000 },
    },
    isLoading: false,
    isError: false,
  }),
  useModelInfo: () => ({
    data: { model: "deepseek-chat", provider: "deepseek", capabilities: { supports_vision: false } },
    isLoading: false,
    isError: false,
  }),
  useConfigSchema: () => ({ data: { category_order: [], fields: {} }, isLoading: false }),
  useConfigDefaults: () => ({ data: {} }),
  useSaveConfig: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  usePatchConfig: () => ({ mutate: patchConfigMock, mutateAsync: patchConfigMock, isPending: false }),
}));

vi.mock("@/hooks/use-env", () => ({
  useEnvVars: () => ({
    data: {
      FIRECRAWL_API_KEY: {
        is_set: true,
        redacted_value: "fc-***52cd",
        description: "Firecrawl API Key",
        url: null,
        category: "tool",
        is_password: true,
        tools: ["web", "browser"],
        advanced: false,
      },
      BRAVE_SEARCH_API_KEY: {
        is_set: false,
        redacted_value: "",
        description: "Brave Search API Key",
        url: null,
        category: "tool",
        is_password: true,
        tools: ["web"],
        advanced: false,
      },
    },
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useSetEnv: () => ({ mutateAsync: vi.fn().mockResolvedValue({ ok: true }), isPending: false }),
  useDeleteEnv: () => ({ mutateAsync: deleteEnvMock, isPending: false }),
  useRevealEnv: () => ({ mutateAsync: vi.fn().mockResolvedValue({ value: "fc-secret" }), isPending: false }),
}));

vi.mock("@/hooks/use-context-inventory", () => ({
  useToolsets: () => ({
    data: [
      { name: "web", enabled: true, configured: true, tools: [] },
      { name: "browser", enabled: true, configured: false, tools: [] },
      { name: "vision", enabled: true, configured: false, tools: [] },
      { name: "memory", enabled: true, configured: true, tools: [] },
    ],
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useToggleToolset: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@/hooks/use-toolset-config", () => ({
  useToolsetConfig: (name: string) => ({
    data: name === "web"
      ? {
          name: "web",
          has_category: true,
          active_search_backend: "brave",
          active_extract_backend: "firecrawl",
          providers: [
            { name: "Brave Search (Free)", badge: "2k/mo", tag: "", env_vars: [{ key: "BRAVE_SEARCH_API_KEY", is_set: false }], is_active: true, status: "ready", web_backend: "brave", capabilities: ["search"], requires_nous_auth: false },
            { name: "Perplexity", badge: "Search", tag: "", env_vars: [{ key: "PERPLEXITY_API_KEY", is_set: false }], is_active: false, status: "needs_key", web_backend: "perplexity", capabilities: ["search", "extract"], requires_nous_auth: false },
            { name: "Firecrawl", badge: "API", tag: "", env_vars: [{ key: "FIRECRAWL_API_KEY", is_set: true }], is_active: true, status: "ready", web_backend: "firecrawl", capabilities: ["search", "extract"], requires_nous_auth: false },
          ],
        }
      : { name, has_category: true, providers: [] },
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
  }),
  useSelectToolsetProvider: () => ({ mutateAsync: selectProviderMock, isPending: false }),
  useSaveToolsetEnv: () => ({ mutateAsync: vi.fn().mockResolvedValue({ ok: true }), isPending: false }),
}));

vi.mock("@/hooks/use-memory", () => ({
  DEFAULT_MEMORY_CHAR_LIMIT: 2200,
  DEFAULT_USER_CHAR_LIMIT: 1375,
  MAX_MEMORY_CHAR_LIMIT: 20000,
  MAX_USER_CHAR_LIMIT: 10000,
  MIN_MEMORY_CHAR_LIMIT: 200,
  MIN_USER_CHAR_LIMIT: 200,
  useMemoryProviders: () => ({ data: { active: "", options: [] }, isLoading: false, isError: false, isFetching: false, refetch: vi.fn() }),
  useMemory: () => ({
    data: {
      memory: { content: "", exists: true, lastModified: 1700000000, entries: [], charCount: 0, charLimit: 2200 },
      user: { content: "", exists: true, lastModified: 1700000000, charCount: 0, charLimit: 1375 },
      stats: { totalSessions: 0, totalMessages: 0 },
    },
    isLoading: false,
    isFetching: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
  useRemoteMemorySummary: () => ({
    data: { active: "", builtin_files: { memory: 12, user: 8 }, pending_count: 0 },
    isPending: false,
    isFetching: false,
    isSuccess: true,
    isError: false,
    refetch: vi.fn(),
  }),
  useAddMemoryEntry: () => ({ mutate: vi.fn(), isPending: false, error: null }),
  useUpdateMemoryEntry: () => ({ mutate: vi.fn(), isPending: false, error: null }),
  useRemoveMemoryEntry: () => ({ mutate: vi.fn(), isPending: false, error: null }),
  useSaveUserProfile: () => ({ mutate: vi.fn(), isPending: false, error: null }),
  useSaveMemoryCharLimits: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock("@/hooks/use-memory-pending", () => ({
  useMemoryPendingSummary: () => ({ data: { pendingCount: 0 }, refetch: vi.fn() }),
}));

vi.mock("@/components/memory/memory-bridge", () => ({
  MemoryBridgePage: () => <div data-testid="memory-bridge-stub">BRIDGE</div>,
}));

vi.mock("@/components/memory/memory-backends-panel", () => ({
  MemoryBackendsPanel: ({ view }: { view: string }) => <div data-testid={`memory-backend-${view}`}>{view}</div>,
}));

vi.mock("@/hooks/use-memory-provider-support", () => ({
  useSupportedMemoryProviders: () => ["openviking"],
}));

vi.mock("@/hooks/use-oauth-providers", () => ({
  useOAuthProviders: () => ({ data: [], isLoading: false }),
}));

vi.mock("@/hooks/use-moa-config", () => ({
  useMoaConfig: () => ({ data: { default_preset: "default", presets: { default: {} } } }),
}));

vi.mock("@/hooks/use-provider-catalog", () => ({
  useProviderCatalog: () => ({ catalog: { providers: [] }, message: "", refresh: vi.fn() }),
}));

vi.mock("@/lib/telemetry", () => ({
  reportPromoClick: (...args: unknown[]) => reportPromoClickMock(...args),
}));

vi.mock("@/lib/external-links", () => ({
  openExternalUrl: (...args: unknown[]) => openExternalUrlMock(...args),
}));

vi.mock("./settings-models-section", () => ({
  ModelsSection: () => <div data-testid="models-section-stub">MODELS_MAIN</div>,
}));

vi.mock("./settings-moa-panel", () => ({
  MoaPanel: () => <div data-testid="h147-moa-panel">H147_MOA_WORKBENCH</div>,
}));

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="loc">{`${loc.pathname}${loc.search}${loc.hash}`}</div>;
}

function renderRoutes(initialEntry: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <LocationProbe />
        <Routes>
          <Route path="/capabilities" element={<CapabilitiesRoute />} />
          <Route path="/models" element={<ModelsRoute />} />
          <Route path="/models/auxiliary" element={<ModelsAuxiliaryRoute />} />
          <Route path="/models/context" element={<div data-testid="ctx-target">CONTEXT</div>} />
          <Route path="/models/moa" element={<ModelsMoaRoute />} />
          <Route path="/web" element={<WebSearchRoute />} />
          <Route path="/browser" element={<div data-testid="browser-target">BROWSER</div>} />
          <Route path="/vision" element={<div data-testid="vision-target">VISION</div>} />
          <Route path="/image-gen" element={<div data-testid="image-gen-target">IMAGE_GEN</div>} />
          <Route path="/env-vars" element={<EnvVarsSection />} />
          <Route path="/config" element={<AdvancedRoute />} />
          <Route path="/memory" element={<MemoryRoute />} />
          <Route path="/memory/bridge" element={<MemoryBridgeRoute />} />
          <Route path="/memconfig" element={<ExternalMemoryRoute page="config" />} />
          <Route path="/openviking" element={<ExternalMemoryRoute page="openviking" />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  (window as any).__HERMES_RUNTIME__ = { platform: "tauri", backendReady: true, currentProfile: "default" };
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  delete (window as any).__HERMES_RUNTIME__;
});

describe("Config & Capability IA integration and guardrails", () => {
  it("registers all new canonical routes in route preload", () => {
    expect(routeKeyForPath("/capabilities")).toBe("capabilities");
    expect(routeKeyForPath("/models/auxiliary")).toBe("modelsAuxiliary");
    expect(routeKeyForPath("/models/context")).toBe("modelsContext");
    expect(routeKeyForPath("/models/moa")).toBe("modelsMoa");
    expect(routeKeyForPath("/web")).toBe("webSearch");
    expect(routeKeyForPath("/browser")).toBe("browserSettings");
    expect(routeKeyForPath("/vision")).toBe("visionSettings");
    expect(routeKeyForPath("/image-gen")).toBe("imageGen");
    expect(routeKeyForPath("/env-vars")).toBe("advanced");
  });

  it.each<[string, string]>([
    ["/models#moa", "/models/moa"],
    ["/models?preset=fast#moa", "/models/moa?preset=fast"],
    ["/models#image-gen", "/image-gen"],
    ["/models#auxiliary-vision", "/vision"],
    ["/models#auxiliary-compression", "/models/context"],
    ["/models#auxiliary-web_extract", "/web"],
    ["/models#auxiliary-approval", "/models/auxiliary?focus=approval"],
    ["/models?section=auxiliary-approval", "/models/auxiliary?focus=approval"],
    ["/models#tool-keys", "/env-vars"],
    ["/config?q=web.", "/web"],
    ["/config?q=browser.", "/browser"],
  ])("redirects legacy link %s -> %s", (from, expected) => {
    renderRoutes(from);
    expect(screen.getByTestId("loc").textContent).toBe(expected);
  });

  it("renders Capability Overview with clickable primary model link and extended links", () => {
    renderRoutes("/capabilities");
    expect(screen.getByRole("link", { name: /主模型：deepseek-chat/ }).getAttribute("href")).toBe("/models");
    expect(screen.getByRole("link", { name: "图片生成" }).getAttribute("href")).toBe("/image-gen");
    expect(screen.getByRole("link", { name: "语音" }).getAttribute("href")).toBe("/voice");
  });

  it("mounts H147/PR #946 MoaPanel untouched inside /models/moa page with ModelsHubTabs horizontal bar", () => {
    renderRoutes("/models/moa");
    expect(screen.getByTestId("h147-moa-panel")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "多模型协作" })).toBeTruthy();
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(5);
    expect(screen.getByRole("tab", { name: /^主模型/ })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /^账号订阅/ })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /^辅助模型/ })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /^上下文/ })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /^多模型协作/ }).getAttribute("aria-selected")).toBe("true");
    for (const tab of tabs) {
      expect(tab.querySelector("svg")).not.toBeNull();
    }
    fireEvent.click(screen.getByRole("tab", { name: /^上下文/ }));
    expect(screen.getByTestId("loc").textContent).toBe("/models/context");
  });

  it("T5 guardrail: buildOwnedAuxiliaryResetPatch resets only active owned background tasks (excluding vision, compression, and deprecated web_extract/skills_hub)", () => {
    const patch = buildOwnedAuxiliaryResetPatch();
    expect(Object.keys(patch.auxiliary).sort()).toEqual(AUXILIARY_OWNED_TASKS.map((t) => t.id).sort());
    expect(patch.auxiliary).not.toHaveProperty("vision");
    expect(patch.auxiliary).not.toHaveProperty("web_extract");
    expect(patch.auxiliary).not.toHaveProperty("skills_hub");
    expect(patch.auxiliary).not.toHaveProperty("compression");
  });

  it("renders AgentKey partner card with referral link and filters extract-only providers on /web", () => {
    renderRoutes("/web");
    const cta = screen.getByRole("button", { name: /前往 AgentKey/ });
    fireEvent.click(cta);
    expect(reportPromoClickMock).toHaveBeenCalledWith("agentkey");
    expect(openExternalUrlMock).toHaveBeenCalledWith(AGENTKEY_REFERRAL_URL);

    // Brave (search-only) appears as 1 choice card (Search), while Perplexity (search+extract) appears as 2 (Search + Extract).
    expect(screen.getAllByRole("button", { name: /Brave（免费层）/ })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /Perplexity/ })).toHaveLength(2);
  });

  it("T3 guardrail: shows shared-key warning and confirms before deleting FIRECRAWL_API_KEY in /env-vars", async () => {
    renderRoutes("/env-vars");
    expect(screen.getByText(/共享：联网检索 \/ 浏览器自动化/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    expect(screen.getByText(/确定删除/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));
    expect(deleteEnvMock).toHaveBeenCalledWith("FIRECRAWL_API_KEY");
  });

  it("P1: restores MemorySystemTabs across all 5 memory routes (local/remote /memory, /memory/bridge, /memconfig, /openviking) without duplicating refresh", () => {
    const routes: Array<[string, string]> = [
      ["/memory", "内置记忆"],
      ["/memory/bridge", "跨工具记忆"],
      ["/memconfig", "外置记忆"],
      ["/openviking", "OpenViking"],
    ];

    for (const [path, activeLabel] of routes) {
      cleanup();
      renderRoutes(path);
      const tablist = screen.getByRole("tablist", { name: "记忆系统" });
      const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));
      expect(tabs.map((el) => el.textContent?.trim()), path).toEqual([
        "内置记忆",
        "外置记忆",
        "跨工具记忆",
        "OpenViking",
      ]);
      expect(screen.getByRole("tab", { name: activeLabel }).getAttribute("aria-selected"), path).toBe("true");
      for (const tab of tabs) {
        expect(tab.querySelector("svg"), `${path} icon`).not.toBeNull();
      }
      if (path === "/memory") {
        // Inline refresh button lives inside the card header; must not be duplicated in MemorySystemTabs.
        expect(screen.getAllByRole("button", { name: "刷新" })).toHaveLength(1);
      }
    }

    // Remote memory mode also renders MemorySystemTabs with a single refresh button.
    cleanup();
    (window as any).__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "remote",
      backendReady: true,
      currentProfile: "default",
    };
    renderRoutes("/memory");
    expect(screen.getByRole("tablist", { name: "记忆系统" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "内置记忆" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getAllByRole("button", { name: "刷新" })).toHaveLength(1);
  });
});
