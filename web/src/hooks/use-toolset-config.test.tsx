// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONFIG_GC_TIME_MS } from "@/lib/query-client";
import { runtime } from "@/lib/runtime";
import { fetchJSON, postJSON, putJSON } from "@/lib/transport";
import { activeProfileAtom } from "@/stores/ui";
import { useToggleToolset, useToolsets } from "./use-context-inventory";
import {
  useRunToolsetPostSetup,
  useSelectToolsetProvider,
  useToolsetConfig,
  useToolsetModels,
  useToolsPostSetupStatus,
} from "./use-toolset-config";

vi.mock("@/lib/transport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/transport")>();
  return {
    ...actual,
    fetchJSON: vi.fn(),
    postJSON: vi.fn(),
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
  vi.mocked(postJSON).mockReset();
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

describe("useToolsPostSetupStatus cache invalidation (H353 A-4)", () => {
  it("invalidates toolsets and config once on fast completion when the first poll is already running:false without looping", async () => {
    vi.mocked(fetchJSON).mockResolvedValue({
      running: false,
      exit_code: 0,
      lines: ["Chromium already cached"],
    } as never);

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    const wrapper = createWrapper(qc);

    const { result, rerender } = renderHook(
      ({ active }: { active: boolean }) => useToolsPostSetupStatus(active),
      { initialProps: { active: false }, wrapper },
    );

    expect(invalidateSpy).not.toHaveBeenCalled();

    rerender({ active: true });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    await waitFor(() => {
      const keys = invalidateSpy.mock.calls.map(([arg]) => (arg as { queryKey?: unknown }).queryKey);
      expect(keys).toEqual([["toolsets"], ["config"]]);
    });

    // Re-rendering while active stays true must NOT loop invalidations or refetches.
    rerender({ active: true });
    rerender({ active: true });
    await act(async () => {
      await Promise.resolve();
    });
    expect(invalidateSpy).toHaveBeenCalledTimes(2);
    expect(vi.mocked(fetchJSON)).toHaveBeenCalledTimes(1);
  });

  it("invalidates toolsets and config once on normal running:true -> running:false transition", async () => {
    vi.mocked(fetchJSON)
      .mockResolvedValueOnce({
        running: true,
        exit_code: null,
        lines: ["Downloading Chromium..."],
      } as never)
      .mockResolvedValueOnce({
        running: false,
        exit_code: 0,
        lines: ["Installed Chromium"],
      } as never);

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    const wrapper = createWrapper(qc);

    const { result } = renderHook(() => useToolsPostSetupStatus(true), { wrapper });
    await waitFor(() => expect(result.current.data?.running).toBe(true));
    expect(invalidateSpy).not.toHaveBeenCalled();

    // Trigger next poll settling to running:false.
    await act(async () => {
      await result.current.refetch();
    });
    await waitFor(() => expect(result.current.data?.running).toBe(false));
    await waitFor(() => {
      const keys = invalidateSpy.mock.calls.map(([arg]) => (arg as { queryKey?: unknown }).queryKey);
      expect(keys).toEqual([["toolsets"], ["config"]]);
    });
    expect(invalidateSpy).toHaveBeenCalledTimes(2);
  });

  it("re-invalidates toolsets and config when post-setup is re-run while active stays true", async () => {
    let pollCount = 0;
    vi.mocked(fetchJSON).mockImplementation(async () => {
      pollCount += 1;
      return {
        running: false,
        exit_code: pollCount === 1 ? 1 : 0,
        lines: [pollCount === 1 ? "network error" : "installed"],
      } as never;
    });
    vi.mocked(postJSON).mockResolvedValue({ ok: true, status: "started", key: "browser" } as never);

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    const wrapper = createWrapper(qc);

    // 1. Re-run with default key via useRunToolsetPostSetup while active stays true
    const { result } = renderHook(
      () => ({
        status: useToolsPostSetupStatus(true),
        run: useRunToolsetPostSetup("browser"),
      }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.status.data?.exit_code).toBe(1));
    await waitFor(() => {
      const keys = invalidateSpy.mock.calls.map(([arg]) => (arg as { queryKey?: unknown }).queryKey);
      expect(keys).toEqual([["toolsets"], ["config"]]);
    });

    invalidateSpy.mockClear();

    await act(async () => {
      await result.current.run.mutateAsync("browser");
    });

    await waitFor(() => expect(result.current.status.data?.exit_code).toBe(0));
    await waitFor(() => {
      const keys = invalidateSpy.mock.calls.map(([arg]) => (arg as { queryKey?: unknown }).queryKey);
      expect(keys).toContainEqual(["actions", "tools-post-setup"]);
      expect(keys.filter((k) => JSON.stringify(k) === '["toolsets"]').length).toBeGreaterThanOrEqual(2);
      expect(keys.filter((k) => JSON.stringify(k) === '["config"]').length).toBe(1);
    });

    // 2. Re-run with incremented activationKey (BrowserSettingsRoute pattern) invalidates cleanly once per run
    invalidateSpy.mockClear();
    const { result: keyed, rerender } = renderHook(
      ({ seq }: { seq: number }) => useToolsPostSetupStatus(seq > 0, seq),
      { initialProps: { seq: 1 }, wrapper },
    );
    await waitFor(() => expect(keyed.current.isSuccess).toBe(true));
    await waitFor(() => expect(invalidateSpy).toHaveBeenCalledTimes(2));

    invalidateSpy.mockClear();
    rerender({ seq: 2 });
    await waitFor(() => expect(keyed.current.isSuccess).toBe(true));
    await waitFor(() => {
      const keys = invalidateSpy.mock.calls.map(([arg]) => (arg as { queryKey?: unknown }).queryKey);
      expect(keys).toEqual([["toolsets"], ["config"]]);
    });
  });
});
