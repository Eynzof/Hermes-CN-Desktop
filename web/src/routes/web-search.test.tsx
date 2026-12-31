// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolsetProviderRow } from "@hermes/protocol";
import {
  __resetRemoteConfigClientForTests,
  __setRemoteConfigIdentityOverrideForTests,
  getRemoteConfigState,
  setRemoteConfigState,
} from "@/lib/remote-config";
import { pickActiveRowForStep, WebSearchRoute } from "./web-search";

const mocks = vi.hoisted(() => ({
  selectProviderMutateAsync: vi.fn(),
  webToolset: {
    name: "web",
    has_category: true,
    active_search_backend: "auto",
    active_extract_backend: "auto",
    providers: [
      {
        name: "Exa (Free)",
        badge: "No key",
        tag: "",
        env_vars: [],
        is_active: false,
        status: "ready",
        web_backend: "exa",
        capabilities: ["search", "extract"],
        requires_nous_auth: false,
      },
      {
        name: "Firecrawl",
        badge: "Paid",
        tag: "",
        env_vars: [{ key: "FIRECRAWL_API_KEY", is_set: false }],
        is_active: false,
        status: "needs_key",
        web_backend: "firecrawl",
        capabilities: ["search", "extract"],
        requires_nous_auth: false,
      },
    ] as ToolsetProviderRow[],
  },
}));

vi.mock("@/hooks/use-profiles", () => ({ useActiveProfileName: () => "default" }));
vi.mock("@/hooks/use-config", () => ({
  useConfig: () => ({ data: { web: {} }, isLoading: false }),
  usePatchConfig: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/use-env", () => ({ useEnvVars: () => ({ data: {} }) }));
vi.mock("@/hooks/use-context-inventory", () => ({
  useToolsets: () => ({ data: [{ name: "web", enabled: true, configured: true, tools: [] }] }),
  useToggleToolset: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/use-toolset-config", () => ({
  useToolsetConfig: () => ({ data: mocks.webToolset, isLoading: false, isError: false, refetch: vi.fn() }),
  useSelectToolsetProvider: () => ({ mutateAsync: mocks.selectProviderMutateAsync, isPending: false }),
}));

beforeEach(() => {
  localStorage.clear();
  __setRemoteConfigIdentityOverrideForTests(null);
  __resetRemoteConfigClientForTests();
  mocks.selectProviderMutateAsync.mockReset();
  mocks.selectProviderMutateAsync.mockResolvedValue({ ok: true });
  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    backendReady: true,
    currentProfile: "default",
    platformArch: "darwin-arm64",
  };
});

afterEach(() => {
  cleanup();
  __setRemoteConfigIdentityOverrideForTests(null);
  __resetRemoteConfigClientForTests();
  delete window.__HERMES_RUNTIME__;
  localStorage.clear();
  vi.clearAllMocks();
});

describe("WebSearchRoute auto/keyless readiness & deprecated web_extract removal (T1-9)", () => {
  it("pickActiveRowForStep resolves ready keyless row when backend is auto or unset", () => {
    const picked = pickActiveRowForStep(mocks.webToolset.providers, "auto", false);
    expect(picked?.name).toBe("Exa (Free)");
    expect(pickActiveRowForStep(mocks.webToolset.providers, undefined, false)?.name).toBe("Exa (Free)");
  });

  it("aligns /web readiness badges with /capabilities in auto mode and hides deprecated auxiliary.web_extract", () => {
    render(
      <MemoryRouter>
        <WebSearchRoute />
      </MemoryRouter>,
    );

    expect(screen.getByText("搜索：就绪 · 正文：就绪")).toBeTruthy();
    expect(screen.getAllByText("Exa（免费免密钥）（自动）")).toHaveLength(2);
    expect(screen.queryByText(/auxiliary\.web_extract/)).toBeNull();
  });

  it("stages web_toolset recommendation as draft-only and NEVER auto-saves until user explicitly confirms (P1-5)", async () => {
    setRemoteConfigState({
      ...getRemoteConfigState(),
      manifestVerified: true,
      recommendationsVerified: true,
      recommendations: {
        schemaVersion: 1,
        updatedAt: "2026-12-30T04:00:00Z",
        placements: [
          {
            id: "rec-web-firecrawl-preset",
            revision: 1,
            slot: "web_search.top",
            capabilityCategory: "web_search",
            vendorId: "firecrawl",
            title: "推荐使用 Firecrawl",
            summary: "支持完整搜索与网页抓取。",
            primaryAction: {
              type: "apply_preset",
              label: "一键选用 Firecrawl",
              preset: {
                kind: "web_toolset",
                providerName: "firecrawl",
                capability: "search",
              },
            },
            conditions: {
              platforms: ["darwin-arm64", "win32-x64"],
            },
            priority: 120,
            dismissible: true,
            publishedAt: "2026-12-30T04:00:00Z",
            expiresAt: "2027-06-30T00:00:00Z",
          },
        ],
      },
    });

    render(
      <JotaiProvider store={createStore()}>
        <MemoryRouter>
          <WebSearchRoute />
        </MemoryRouter>
      </JotaiProvider>,
    );

    // Clicking apply_preset MUST NOT call PUT /api/tools/toolsets/web/provider immediately!
    fireEvent.click(screen.getByText("一键选用 Firecrawl"));
    expect(mocks.selectProviderMutateAsync).not.toHaveBeenCalled();
    expect(screen.getByTestId("web-preset-draft-banner")).toBeTruthy();

    // Cancel clears draft without writing anything
    fireEvent.click(screen.getByTestId("web-preset-cancel"));
    expect(screen.queryByTestId("web-preset-draft-banner")).toBeNull();
    expect(mocks.selectProviderMutateAsync).not.toHaveBeenCalled();

    // Explicit confirm commits the staged preset
    fireEvent.click(screen.getByText("一键选用 Firecrawl"));
    fireEvent.click(screen.getByTestId("web-preset-confirm"));
    expect(mocks.selectProviderMutateAsync).toHaveBeenCalledTimes(1);
    expect(mocks.selectProviderMutateAsync).toHaveBeenCalledWith({
      provider: "Firecrawl",
      capability: "search",
    });
  });

  it("navigates from /web global network proxy entry bar to /connection#network-proxy", () => {
    function LocationProbe() {
      const loc = useLocation();
      return <div data-testid="loc">{`${loc.pathname}${loc.hash}`}</div>;
    }

    render(
      <MemoryRouter initialEntries={["/web"]}>
        <LocationProbe />
        <WebSearchRoute />
      </MemoryRouter>,
    );

    expect(screen.getByTestId("web-network-proxy-entry")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "前往网络代理设置" }));
    expect(screen.getByTestId("loc").textContent).toBe("/connection#network-proxy");
  });
});
