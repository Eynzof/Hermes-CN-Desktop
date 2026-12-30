// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider as JotaiProvider } from "jotai";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecommendationSlotId, RemotePlacementItem } from "@hermes/protocol";
import { AppSidebar } from "@/components/app-shell/app-sidebar";
import { ErrorNotice } from "@/components/chat/timeline/message-system-notices";
import { StepModelSetup } from "@/components/onboarding/step-model-setup";
import {
  __resetRemoteConfigClientForTests,
  __setRemoteConfigIdentityOverrideForTests,
  getRemoteConfigState,
  setRemoteConfigState,
} from "@/lib/remote-config";
import { ConfirmProvider } from "@/lib/use-confirm";
import { BrowserSettingsRoute } from "@/routes/browser-settings";
import { DetailComposerBanners } from "@/routes/detail-composer-banners";
import { ExternalMemoryRoute } from "@/routes/external-memory";
import { ImageGenRoute } from "@/routes/image-gen";
import { McpRoute } from "@/routes/mcp";
import { PanelRoute } from "@/routes/panel";
import { SkillMarket } from "@/routes/skills-panels";
import { VisionSettingsRoute } from "@/routes/vision-settings";
import { INITIAL_UPDATE_STATE } from "@/lib/software-update";

const mocks = vi.hoisted(() => ({
  addMcpMutate: vi.fn(),
  selectBrowserProvider: vi.fn().mockResolvedValue({ ok: true }),
}));

vi.mock("@/lib/external-links", () => ({
  openExternalUrl: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: vi.fn().mockRejectedValue(new Error("HTTP 404: Not Found")),
  postJSON: vi.fn(),
  putJSON: vi.fn(),
  deleteJSON: vi.fn(),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

vi.mock("@/hooks/use-config", () => ({
  useConfig: () => ({
    data: {
      model: { supports_vision: false },
      agent: { image_input_mode: "auto" },
      auxiliary: {},
      browser: {},
      image_gen: {},
    },
    isLoading: false,
  }),
  useModelInfo: () => ({
    data: { model: "", configured: false, capabilities: { supports_vision: false } },
  }),
  useSaveConfig: () => ({ mutateAsync: vi.fn(), isPending: false }),
  usePatchConfig: () => ({ mutateAsync: vi.fn(), isPending: false, isError: false, error: null, reset: vi.fn() }),
}));

vi.mock("@/hooks/use-env", () => ({
  useEnvVars: () => ({ data: {} }),
  useSetEnv: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRevealEnv: () => ({ mutateAsync: vi.fn() }),
  useDeleteEnv: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock("@/hooks/use-oauth-providers", () => ({
  useOAuthProviders: () => ({ data: [] }),
}));

vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({
    probeProvider: vi.fn(),
    setRuntimeModel: vi.fn(),
    listProviderModels: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-provider-catalog", () => ({
  useProviderCatalog: () => ({ catalog: { providers: [] } }),
}));

vi.mock("@/hooks/use-context-inventory", () => ({
  useToolsets: () => ({
    data: [
      { name: "browser", enabled: true },
      { name: "vision", enabled: true },
    ],
  }),
  useToggleToolset: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: null, reset: vi.fn() }),
}));

vi.mock("@/hooks/use-toolset-config", () => ({
  useToolsetConfig: () => ({
    data: {
      name: "browser",
      has_category: true,
      providers: [
        { name: "Local Chromium", badge: "Free", tag: "local", env_vars: [], is_active: true, status: "ready" },
        { name: "Browserbase", badge: "Paid", tag: "cloud", env_vars: [], is_active: false, status: "needs_key" },
      ],
    },
    isLoading: false,
    isFetching: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useToolsetModels: () => ({ data: undefined, isLoading: false, isFetching: false }),
  useSelectToolsetProvider: () => ({ mutateAsync: mocks.selectBrowserProvider, isPending: false }),
  useSelectToolsetModel: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useSaveToolsetEnv: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRunToolsetPostSetup: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useToolsPostSetupStatus: () => ({ data: undefined }),
  isPostSetupRunning: () => false,
}));

vi.mock("@/hooks/use-mcp", async () => {
  const actual = await vi.importActual<typeof import("@/hooks/use-mcp")>("@/hooks/use-mcp");
  return {
    ...actual,
    useMcpServersFull: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }),
    useAddMcpServer: () => ({ mutate: mocks.addMcpMutate, isPending: false }),
    useRemoveMcpServer: () => ({ mutate: vi.fn(), isPending: false }),
    useSetMcpEnabled: () => ({ mutate: vi.fn(), isPending: false }),
    useTestMcpServer: () => ({ mutate: vi.fn(), isPending: false }),
    reloadMcp: vi.fn().mockResolvedValue({ status: "reloaded" }),
  };
});

vi.mock("@/hooks/use-memory-provider-support", () => ({
  useSupportedMemoryProviders: () => ["openviking"],
}));

vi.mock("@/components/memory/memory-backends-panel", () => ({
  MemoryBackendsPanel: () => <div data-testid="mock-memory-backends-panel" />,
}));

vi.mock("@/components/memory/memory-system-tabs", () => ({
  MemorySystemTabs: () => <div data-testid="mock-memory-tabs" />,
}));

vi.mock("@/components/settings/auxiliary-slot-editor", () => ({
  AuxiliarySlotEditor: () => <div data-testid="mock-aux-editor" />,
}));

vi.mock("@/components/onboarding/local-discovery-card", () => ({
  LocalDiscoveryCard: () => null,
}));

vi.mock("@/hooks/use-sessions", () => ({
  useSessions: () => ({ data: { sessions: [], total: 0 }, isLoading: false }),
}));

vi.mock("@/components/panel/panel-composer", () => ({
  PanelComposer: () => <div data-testid="mock-panel-composer" />,
}));

vi.mock("@/components/panel/first-run-checklist", () => ({
  FirstRunChecklist: () => <div data-testid="mock-first-run-checklist" />,
}));

vi.mock("@/hooks/use-software-update", () => ({
  useSoftwareUpdate: () => ({ state: INITIAL_UPDATE_STATE, supported: true }),
}));

vi.mock("@/hooks/use-gateway-restart", () => ({
  useGatewayRestartAction: () => ({ restart: vi.fn(), phase: "idle", busy: false, locked: false, message: null }),
}));

vi.mock("@/hooks/use-status", () => ({
  useStatus: () => ({ data: { version: "1.0.8" }, isError: false }),
}));

vi.mock("@/hooks/use-memory-pending", () => ({
  useMemoryPendingSummary: () => ({ data: { pendingCount: 0 } }),
}));

vi.mock("@/components/app-shell/workbench-sidebar", () => ({
  WorkbenchSidebar: () => <div data-testid="mock-workbench-sidebar" />,
}));

vi.mock("@/components/app-shell/capability-sidebar", () => ({
  CapabilitySidebar: () => <div data-testid="mock-capability-sidebar" />,
}));

vi.mock("@/components/app-shell/advanced-sidebar", () => ({
  AdvancedSidebar: () => <div data-testid="mock-advanced-sidebar" />,
}));

const TEN_SLOTS: readonly RecommendationSlotId[] = [
  "onboarding.model_setup",
  "mcp.directory",
  "skills.market",
  "image_gen.top",
  "browser.cloud",
  "vision.auxiliary",
  "memory.external",
  "sidebar.footer",
  "chat.empty_state",
  "error.recovery",
];

function makePlacement(
  slot: RecommendationSlotId,
  overrides: Partial<RemotePlacementItem> = {},
): RemotePlacementItem {
  return {
    id: `rec-${slot.replace(/[^a-z0-9]/g, "-")}-v1`,
    revision: 1,
    slot,
    capabilityCategory: "community_slot",
    vendorId: "hermes-partner",
    title: `测试推荐 ${slot}`,
    summary: `针对 ${slot} 槽位的验证卡片。`,
    primaryAction: {
      type: "external_link",
      label: "查看详情",
      url: "https://hermesagent.org.cn/docs",
    },
    priority: 100,
    dismissible: true,
    publishedAt: "2026-12-30T00:00:00Z",
    expiresAt: "2027-12-31T00:00:00Z",
    ...overrides,
  };
}

function renderHost(slot: RecommendationSlotId, store = createStore()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let node: ReactNode;
  switch (slot) {
    case "onboarding.model_setup":
      node = (
        <StepModelSetup
          backendReady
          replay={false}
          onBack={vi.fn()}
          onSkip={vi.fn()}
          onSaved={vi.fn()}
        />
      );
      break;
    case "mcp.directory":
      node = <McpRoute />;
      break;
    case "skills.market":
      node = <SkillMarket />;
      break;
    case "image_gen.top":
      node = <ImageGenRoute />;
      break;
    case "browser.cloud":
      node = <BrowserSettingsRoute />;
      break;
    case "vision.auxiliary":
      node = <VisionSettingsRoute />;
      break;
    case "memory.external":
      node = <ExternalMemoryRoute page="config" />;
      break;
    case "sidebar.footer":
      node = <AppSidebar />;
      break;
    case "chat.empty_state":
      node = <PanelRoute />;
      break;
    case "error.recovery":
      node = <ErrorNotice text="HTTP 503: Service Unavailable" isLatest />;
      break;
    default:
      throw new Error(`Unexpected slot: ${slot}`);
  }

  return render(
    <JotaiProvider store={store}>
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ConfirmProvider>{node}</ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </JotaiProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  mocks.addMcpMutate.mockReset();
  mocks.selectBrowserProvider.mockReset().mockResolvedValue({ ok: true });
  __setRemoteConfigIdentityOverrideForTests({ communityFeaturesEnabled: true });
  __resetRemoteConfigClientForTests();
  window.__HERMES_RUNTIME__ = { platform: "tauri", backendReady: true, currentProfile: "default" };
});

afterEach(() => {
  cleanup();
  delete window.__HERMES_RUNTIME__;
  __setRemoteConfigIdentityOverrideForTests(null);
  __resetRemoteConfigClientForTests();
  localStorage.clear();
});

describe("All 10 newly mounted invisible <PlacementSlot /> mounts", () => {
  it.each(TEN_SLOTS)(
    "slot %s renders null when empty, hides on Enterprise/Pure builds, and renders when verified & matching",
    (slot) => {
      // 1. No placement -> renders null (zero DOM element)
      const emptyView = renderHost(slot);
      expect(screen.queryByTestId(`placement-slot-${slot}`)).toBeNull();
      emptyView.unmount();

      // 2. Active verified placement -> renders inside the real host view
      setRemoteConfigState({
        ...getRemoteConfigState(),
        manifestVerified: true,
        recommendationsVerified: true,
        recommendations: {
          schemaVersion: 1,
          updatedAt: "2026-12-31T00:00:00Z",
          placements: [makePlacement(slot)],
        },
      });
      const activeView = renderHost(slot);
      expect(screen.getByTestId(`placement-slot-${slot}`)).toBeTruthy();
      expect(screen.getByText(`测试推荐 ${slot}`)).toBeTruthy();
      activeView.unmount();

      // 3. Enterprise / Pure isolated build -> strictly hidden even when placement exists
      __setRemoteConfigIdentityOverrideForTests({ communityFeaturesEnabled: false });
      renderHost(slot);
      expect(screen.queryByTestId(`placement-slot-${slot}`)).toBeNull();
    },
  );

  it("mounts error.recovery inside DetailComposerBanners when a banner error is active and renders null when clean", () => {
    setRemoteConfigState({
      ...getRemoteConfigState(),
      manifestVerified: true,
      recommendationsVerified: true,
      recommendations: {
        schemaVersion: 1,
        updatedAt: "2026-12-31T00:00:00Z",
        placements: [makePlacement("error.recovery")],
      },
    });

    const baseProps = {
      visibleRouteConflict: null,
      activeModel: "deepseek-v4-flash",
      onDismissConflict: vi.fn(),
      routeMismatchRecovery: {
        mismatch: null,
        paused: null,
        busy: false,
        error: null as string | null,
        switchAndSend: vi.fn(),
        useActualAndSend: vi.fn(),
        dismiss: vi.fn(),
        clearPaused: vi.fn(),
      } as unknown as Parameters<typeof DetailComposerBanners>[0]["routeMismatchRecovery"],
      sendQueue: {
        isArchived: false,
        isUnarchiving: false,
        unarchiveError: null as string | null,
        unarchiveNow: vi.fn(),
        queuedPrompts: [],
        steeringQueuedId: null,
        steerNotice: null,
        drainError: null as string | null,
        routeDriftHold: false,
        onQueueSendNow: vi.fn(),
        onQueueEdit: vi.fn(),
        onQueueDelete: vi.fn(),
      } as unknown as Parameters<typeof DetailComposerBanners>[0]["sendQueue"],
      btw: {
        items: [],
        open: false,
        loadingCount: 0,
        setOpen: vi.fn(),
        dismiss: vi.fn(),
        clearAll: vi.fn(),
        ask: vi.fn(),
        forkItem: vi.fn(),
      } as unknown as Parameters<typeof DetailComposerBanners>[0]["btw"],
      runtimeIsBusy: false,
      composerLocked: false,
    };

    const { rerender } = render(
      <JotaiProvider store={createStore()}>
        <MemoryRouter>
          <DetailComposerBanners {...baseProps} />
        </MemoryRouter>
      </JotaiProvider>,
    );
    expect(screen.queryByTestId("placement-slot-error.recovery")).toBeNull();

    rerender(
      <JotaiProvider store={createStore()}>
        <MemoryRouter>
          <DetailComposerBanners
            {...baseProps}
            sendQueue={{ ...baseProps.sendQueue, drainError: "HTTP 503: upstream unavailable" }}
          />
        </MemoryRouter>
      </JotaiProvider>,
    );
    expect(screen.getByTestId("placement-slot-error.recovery")).toBeTruthy();
  });

  it("enforces draft-only apply_preset on mcp.directory and browser.cloud (never auto-saves)", () => {
    setRemoteConfigState({
      ...getRemoteConfigState(),
      manifestVerified: true,
      recommendationsVerified: true,
      recommendations: {
        schemaVersion: 1,
        updatedAt: "2026-12-31T00:00:00Z",
        placements: [
          makePlacement("mcp.directory", {
            primaryAction: {
              type: "apply_preset",
              label: "预填远程 MCP",
              preset: {
                kind: "mcp_template",
                name: "docs-mcp",
                transport: "http",
                url: "https://docs.example.com/mcp",
              },
            },
          }),
          makePlacement("browser.cloud", {
            primaryAction: {
              type: "apply_preset",
              label: "预选云浏览器",
              preset: {
                kind: "browser_toolset",
                providerName: "Browserbase",
              },
            },
          }),
        ],
      },
    });

    const mcpView = renderHost("mcp.directory");
    fireEvent.click(screen.getByRole("button", { name: "预填远程 MCP" }));
    expect(mocks.addMcpMutate).not.toHaveBeenCalled();
    expect((screen.getByPlaceholderText("例如 filesystem") as HTMLInputElement).value).toBe("docs-mcp");
    expect((screen.getByPlaceholderText("https://example.com/mcp") as HTMLInputElement).value).toBe(
      "https://docs.example.com/mcp",
    );
    mcpView.unmount();

    renderHost("browser.cloud");
    fireEvent.click(screen.getByRole("button", { name: "预选云浏览器" }));
    expect(mocks.selectBrowserProvider).not.toHaveBeenCalled();
    expect(screen.getByTestId("browser-preset-draft-banner")).toBeTruthy();
  });
});
