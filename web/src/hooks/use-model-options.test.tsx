// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelOptionsResult } from "@hermes/protocol";
import {
  getCachedModelOptions,
  hasModelOptionsFallbackWarning,
  invalidateModelOptionsCache,
  MODEL_OPTIONS_CACHE_TTL_MS,
  MODEL_OPTIONS_FALLBACK_TTL_MS,
} from "@/lib/model-options-cache";
import { useModelOptions } from "./use-model-options";

const rpc = vi.hoisted(() => vi.fn<() => Promise<ModelOptionsResult>>());

vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({
    getModelOptions: () => getCachedModelOptions(undefined, rpc),
  }),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

const FALLBACK_WARNING = "Live model discovery is unavailable; showing bundled fallback models.";

const persistentUltraFallback: ModelOptionsResult = {
  provider: "google-ai-ultra",
  model: "gemini-4-neon",
  providers: [
    {
      slug: "google-ai-ultra",
      name: "Google AI Ultra",
      authenticated: true,
      models: ["gemini-4-neon", "gemini-4-hydrogen"],
      warning: FALLBACK_WARNING,
    },
  ],
};

function Probe() {
  useModelOptions();
  return null;
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  invalidateModelOptionsCache();
  rpc.mockReset();
  window.__HERMES_RUNTIME__ = {
    connectionMode: "managed",
    apiBaseUrl: "http://127.0.0.1:9120",
    currentProfile: "default",
  };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  invalidateModelOptionsCache();
  delete window.__HERMES_RUNTIME__;
});

describe("H261 Item 6: useModelOptions anti-storm & transient vs persistent fallback classification", () => {
  it("ignores non-fallback config/auth/virtual provider warnings so they never shorten staleTime", () => {
    expect(
      hasModelOptionsFallbackWarning({
        providers: [
          {
            slug: "gemini",
            authenticated: false,
            warning: "paste GEMINI_API_KEY to activate",
          },
          {
            slug: "moa",
            source: "virtual",
            authenticated: true,
            warning:
              "Aggregator is the acting model billed for the run; references only advise once per user turn by default.",
          },
          {
            slug: "anthropic",
            authenticated: false,
            warning: "Configured provider missing usable credentials; paste ANTHROPIC_API_KEY to reactivate.",
          },
        ],
      }),
    ).toBe(false);
  });

  it("settles persistent steady-state fallback warnings (e.g. google-ai-ultra) to 5m TTL instead of 2.5s refetch storm", async () => {
    let now = 50_000;
    let calls = 0;
    const loader = async () => {
      calls += 1;
      return persistentUltraFallback;
    };

    // 1st call: cold-boot fallback -> expires once after 2.5s to allow transient recovery
    await getCachedModelOptions(undefined, loader, () => now);
    expect(calls).toBe(1);

    now += MODEL_OPTIONS_FALLBACK_TTL_MS;
    // 2nd call: same fallback warning persists -> confirmed steady-state, promoted to 5m TTL
    await getCachedModelOptions(undefined, loader, () => now);
    expect(calls).toBe(2);

    // Subsequent calls every 2.5s for 4+ minutes MUST hit cache (zero RPC storm)
    for (let i = 0; i < 10; i += 1) {
      now += MODEL_OPTIONS_FALLBACK_TTL_MS * 4;
      await getCachedModelOptions(undefined, loader, () => now);
    }
    expect(calls).toBe(2);

    // Explicit invalidation (account/model switch or refresh) immediately fetches fresh data
    invalidateModelOptionsCache();
    await getCachedModelOptions(undefined, loader, () => now);
    expect(calls).toBe(3);

    // Still expires normally after full 5m TTL
    now += MODEL_OPTIONS_CACHE_TTL_MS;
    await getCachedModelOptions(undefined, loader, () => now);
    expect(calls).toBe(4);
  });

  it("stops useModelOptions React Query refetch storms on repeated mounts/focus once steady-state fallback is confirmed, while refreshing immediately on invalidation", async () => {
    rpc.mockResolvedValue(persistentUltraFallback);
    const qc = new QueryClient({
      defaultOptions: {
        queries: { retry: false, refetchOnWindowFocus: true },
      },
    });

    // Mount #1: initial fetch
    const first = render(
      <QueryClientProvider client={qc}>
        <Probe />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(1));
    first.unmount();

    // Advance 3s -> Mount #2: allowed 1 transient recovery check
    await act(async () => {
      vi.advanceTimersByTime(MODEL_OPTIONS_FALLBACK_TTL_MS + 500);
    });
    const second = render(
      <QueryClientProvider client={qc}>
        <Probe />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
    second.unmount();

    // Advance 3s multiple times & remount repeatedly: MUST stay at 2 calls (no 2.5s storm!)
    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        vi.advanceTimersByTime(MODEL_OPTIONS_FALLBACK_TTL_MS + 1_000);
      });
      const mount = render(
        <QueryClientProvider client={qc}>
          <Probe />
        </QueryClientProvider>,
      );
      await act(async () => {
        await Promise.resolve();
      });
      mount.unmount();
    }
    expect(rpc).toHaveBeenCalledTimes(2);

    // Account/config switch invalidates cache + query -> immediately refetches
    invalidateModelOptionsCache();
    await qc.invalidateQueries({ queryKey: ["model-options"] });
    const afterSwitch = render(
      <QueryClientProvider client={qc}>
        <Probe />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(3));
    afterSwitch.unmount();
    qc.clear();
  });
});
