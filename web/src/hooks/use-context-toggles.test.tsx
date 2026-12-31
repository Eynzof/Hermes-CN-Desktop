// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activeProfileAtom } from "@/stores/ui";

const mocks = vi.hoisted(() => ({
  mcpServers: [{ name: "github", enabled: true }],
  setMcpMutateAsync: vi.fn(async () => ({ ok: true })),
  reloadMcp: vi.fn(async () => ({ status: "ok" })),
}));

vi.mock("@/hooks/use-mcp", () => ({
  useMcpServersFull: () => ({ data: mocks.mcpServers }),
  useSetMcpEnabled: () => ({ mutateAsync: mocks.setMcpMutateAsync }),
  reloadMcp: mocks.reloadMcp,
}));

vi.mock("@/hooks/use-skills", () => ({
  useSkills: () => ({ data: [] }),
  useBundledSkills: () => ({ data: { essential: [] } }),
  useToggleSkill: () => ({ mutateAsync: vi.fn() }),
}));

vi.mock("@/hooks/use-context-inventory", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-context-inventory")>();
  return {
    ...actual,
    useToolsets: () => ({ data: [] }),
    useToggleToolset: () => ({ mutateAsync: vi.fn() }),
  };
});

import { useContextToggles } from "./use-context-toggles";
import { contextItemRoute } from "@/lib/context-inventory";

function makeWrapper(activeProfile: string) {
  const store = createStore();
  store.set(activeProfileAtom, activeProfile);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <Provider store={store}>
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      </Provider>
    );
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("useContextToggles & contextItemRoute under canonical multi-profile gateway", () => {
  const mcpItem = { id: "mcp:github", kind: "mcp_server" as const, name: "github", tokens: 120, has_text: false };

  it("unlocks MCP toggle and navigation when inspector.profile matches activeProfile (default)", () => {
    const { result } = renderHook(
      () =>
        useContextToggles(
          { key: "default:s1", resolveSession: async () => "s1", profile: "default" },
          true,
        ),
      { wrapper: makeWrapper("default") },
    );
    const toggle = result.current.toggleFor(mcpItem);
    expect(toggle).not.toBeNull();
    expect(toggle?.on).toBe(true);
    expect(contextItemRoute(mcpItem, "default", "default")).toBe("/mcp?server=github");
    expect(contextItemRoute({ kind: "memory", name: "" }, "default", "default")).toBe("/memory?tab=entries");
    expect(contextItemRoute({ kind: "soul", name: "" }, "default", "default")).toBe("/soul?tab=custom");
  });

  it("unlocks MCP toggle and navigation when inspector.profile matches activeProfile (named profile master)", () => {
    const { result } = renderHook(
      () =>
        useContextToggles(
          { key: "master:s2", resolveSession: async () => "s2", profile: "master" },
          true,
        ),
      { wrapper: makeWrapper("master") },
    );
    const toggle = result.current.toggleFor(mcpItem);
    expect(toggle).not.toBeNull();
    expect(contextItemRoute(mcpItem, "master", "master")).toBe("/mcp?server=github");
    expect(contextItemRoute({ kind: "memory", name: "" }, "master", "master")).toBe("/memory?tab=entries");
  });

  it("locks MCP toggle and cross-profile routes when inspector.profile differs from activeProfile", () => {
    const { result } = renderHook(
      () =>
        useContextToggles(
          { key: "default:s1", resolveSession: async () => "s1", profile: "default" },
          true,
        ),
      { wrapper: makeWrapper("master") },
    );
    expect(result.current.toggleFor(mcpItem)).toBeNull();
    expect(result.current.isCrossProfile).toBe(true);
    expect(contextItemRoute(mcpItem, "default", "master")).toBeNull();
    expect(contextItemRoute({ kind: "memory", name: "" }, "default", "master")).toBeNull();
    expect(contextItemRoute({ kind: "soul", name: "" }, "default", "master")).toBeNull();
    expect(contextItemRoute({ kind: "skill", name: "pdf" }, "default", "master")).toBe(
      "/skills?skill=pdf&profile=default",
    );
  });
});
