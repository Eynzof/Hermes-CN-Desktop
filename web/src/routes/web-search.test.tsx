// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolsetProviderRow } from "@hermes/protocol";
import { pickActiveRowForStep, WebSearchRoute } from "./web-search";

const mocks = vi.hoisted(() => ({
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
  useSelectToolsetProvider: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

beforeEach(() => {
  window.__HERMES_RUNTIME__ = { platform: "tauri", backendReady: true, currentProfile: "default" };
});

afterEach(() => {
  cleanup();
  delete window.__HERMES_RUNTIME__;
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
    expect(screen.getAllByText("Exa (Free)（自动）")).toHaveLength(2);
    expect(screen.queryByText(/auxiliary\.web_extract/)).toBeNull();
  });
});
