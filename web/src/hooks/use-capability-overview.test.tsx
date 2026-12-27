// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useCapabilityOverview } from "./use-capability-overview";
import { useSaveConfig } from "./use-config";
import { useDeleteEnv, useSetEnv } from "./use-env";

const fixture = vi.hoisted(() => ({ extract: false, key: false }));
vi.mock("./use-profiles", () => ({ useActiveProfileName: () => "default" }));
vi.mock("./use-memory-provider-support", () => ({ useSupportedMemoryProviders: () => ["openviking"] }));
vi.mock("@/lib/runtime", () => ({ runtime: { isBackendReady: () => true } }));
vi.mock("@/lib/model-options-cache", () => ({ refreshModelOptions: vi.fn() }));
vi.mock("@/lib/provider-listings", () => ({ clearProviderListings: vi.fn() }));
vi.mock("@/lib/transport", () => ({
  fetchJSON: async (url: string) => {
    switch (url.split("?")[0]) {
      case "/api/tools/toolsets":
        return [{ name: "web", enabled: true }];
      case "/api/tools/toolsets/web/config":
        return {
          active_search_backend: "brave-free",
          active_extract_backend: fixture.extract ? "exa" : "brave-free",
          providers: [
            { web_backend: "brave-free", status: "ready", capabilities: ["search"] },
            { web_backend: "exa", status: fixture.key ? "ready" : "needs_keys", capabilities: ["extract"] },
          ],
        };
      default:
        return {};
    }
  },
  putJSON: async (path: string) => {
    if (path === "/api/config") fixture.extract = true;
    if (path === "/api/env") fixture.key = true;
    return { ok: true };
  },
  deleteJSON: async () => { fixture.key = false; return { ok: true }; },
}));

afterEach(cleanup);

it("refreshes inactive toolset queries on returning from configuration and key changes", async () => {
  fixture.extract = false;
  fixture.key = false;
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) =>
    <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => ({ save: useSaveConfig(), set: useSetEnv(), remove: useDeleteEnv() }), { wrapper });

  async function visit(expected: string) {
    const page = renderHook(useCapabilityOverview, { wrapper });
    await waitFor(() => expect(page.result.current.refreshing).toBe(false));
    expect(page.result.current.nodes.find((node) => node.id === "web")?.state).toBe(expected);
    page.unmount();
  }

  await visit("partial");
  await act(async () => { await result.current.set.mutateAsync({ key: "EXA_API_KEY", value: "example" }); });
  await visit("partial");
  await act(async () => { await result.current.save.mutateAsync({ web: { extract_backend: "exa" } }); });
  await visit("configured");
  await act(async () => { await result.current.remove.mutateAsync("EXA_API_KEY"); });
  await visit("partial");
  await act(async () => { await result.current.set.mutateAsync({ key: "EXA_API_KEY", value: "example" }); });
  await visit("configured");
  client.clear();
});
