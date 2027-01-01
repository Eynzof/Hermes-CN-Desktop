// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONFIG_GC_TIME_MS } from "@/lib/query-client";
import { runtime } from "@/lib/runtime";
import { fetchJSON, putJSON } from "@/lib/transport";
import { activeProfileAtom } from "@/stores/ui";
import { useToggleToolset, useToolsets } from "./use-context-inventory";
import {
  useSelectToolsetProvider,
  useToolsetConfig,
  useToolsetModels,
} from "./use-toolset-config";

vi.mock("@/lib/transport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/transport")>();
  return {
    ...actual,
    fetchJSON: vi.fn(),
    putJSON: vi.fn(),
  };
});

function createWrapper(qc: QueryClient, profile = "default") {
  const store = createStore();
  store.set(activeProfileAtom, profile);
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <Provider store={store}>
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      </Provider>
    );
  };
}

beforeEach(() => {
  vi.spyOn(runtime, "isBackendReady").mockReturnValue(true);
  vi.mocked(fetchJSON).mockReset();
  vi.mocked(putJSON).mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("toolset config & inventory client-side caching (H347)", () => {
  it("caches useToolsetConfig with staleTime 60s and gcTime CONFIG_GC_TIME_MS, and invalidates on provider change", async () => {
    let fetchCount = 0;
    vi.mocked(fetchJSON).mockImplementation(async () => {
      fetchCount += 1;
      return {
        name: "browser",
        has_category: true,
        providers: [
          {
            name: fetchCount === 1 ? "Local Chromium" : "Browserbase",
            badge: "local",
            tag: "",
            env_vars: [],
            is_active: true,
            status: "ready",
          },
        ],
      } as never;
    });
    vi.mocked(putJSON).mockResolvedValue({ ok: true, needs_nous_auth: false } as never);

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = createWrapper(qc);

    const first = renderHook(() => useToolsetConfig("browser"), { wrapper });
    await waitFor(() => expect(first.result.current.isSuccess).toBe(true));
    expect(fetchCount).toBe(1);
    expect(first.result.current.data?.providers[0]?.name).toBe("Local Chromium");

    const query = qc.getQueryCache().find({ queryKey: ["toolsets", "default", "config", "browser"] });
    const opts = query?.options as { staleTime?: number; gcTime?: number } | undefined;
    expect(opts?.staleTime).toBe(60_000);
    expect(opts?.gcTime).toBe(CONFIG_GC_TIME_MS);

    first.unmount();

    // Remount within 60s serves cached data immediately without refetching.
    const second = renderHook(() => useToolsetConfig("browser"), { wrapper });
    expect(second.result.current.isLoading).toBe(false);
    expect(second.result.current.data?.providers[0]?.name).toBe("Local Chromium");
    expect(fetchCount).toBe(1);

    // Selecting a provider invalidates ["toolsets"] so data refreshes immediately.
    const mutation = renderHook(() => useSelectToolsetProvider("browser"), { wrapper });
    await act(async () => {
      await mutation.result.current.mutateAsync({ provider: "Browserbase" });
    });

    await waitFor(() => expect(fetchCount).toBe(2));
    await waitFor(() =>
      expect(second.result.current.data?.providers[0]?.name).toBe("Browserbase"),
    );
  });

  it("caches useToolsetModels with staleTime 60s and gcTime CONFIG_GC_TIME_MS", async () => {
    vi.mocked(fetchJSON).mockResolvedValue({
      models: [{ id: "gpt-image-1", name: "GPT Image 1" }],
    } as never);

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = createWrapper(qc);

    const first = renderHook(() => useToolsetModels("image_gen", "openai"), { wrapper });
    await waitFor(() => expect(first.result.current.isSuccess).toBe(true));
    expect(vi.mocked(fetchJSON)).toHaveBeenCalledTimes(1);

    const query = qc
      .getQueryCache()
      .find({ queryKey: ["toolsets", "default", "models", "image_gen", "openai"] });
    const opts = query?.options as { staleTime?: number; gcTime?: number } | undefined;
    expect(opts?.staleTime).toBe(60_000);
    expect(opts?.gcTime).toBe(CONFIG_GC_TIME_MS);

    first.unmount();

    const second = renderHook(() => useToolsetModels("image_gen", "openai"), { wrapper });
    expect(second.result.current.isLoading).toBe(false);
    expect(vi.mocked(fetchJSON)).toHaveBeenCalledTimes(1);
  });

  it("caches useToolsets with staleTime 60s and gcTime CONFIG_GC_TIME_MS, and invalidates on toggle", async () => {
    let fetchCount = 0;
    vi.mocked(fetchJSON).mockImplementation(async () => {
      fetchCount += 1;
      return [{ name: "browser", enabled: fetchCount === 1, tools: [] }] as never;
    });
    vi.mocked(putJSON).mockResolvedValue({ ok: true } as never);

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = createWrapper(qc);

    const first = renderHook(() => useToolsets(true), { wrapper });
    await waitFor(() => expect(first.result.current.isSuccess).toBe(true));
    expect(fetchCount).toBe(1);
    expect(first.result.current.data?.[0]?.enabled).toBe(true);

    const query = qc.getQueryCache().find({ queryKey: ["toolsets", "default"] });
    const opts = query?.options as { staleTime?: number; gcTime?: number } | undefined;
    expect(opts?.staleTime).toBe(60_000);
    expect(opts?.gcTime).toBe(CONFIG_GC_TIME_MS);

    first.unmount();

    const second = renderHook(() => useToolsets(true), { wrapper });
    expect(second.result.current.isLoading).toBe(false);
    expect(second.result.current.data?.[0]?.enabled).toBe(true);
    expect(vi.mocked(fetchJSON)).toHaveBeenCalledTimes(1);

    const toggle = renderHook(() => useToggleToolset(), { wrapper });
    await act(async () => {
      await toggle.result.current.mutateAsync({ name: "browser", enabled: false });
    });

    await waitFor(() => expect(fetchCount).toBe(2));
    await waitFor(() => expect(second.result.current.data?.[0]?.enabled).toBe(false));
  });
});
