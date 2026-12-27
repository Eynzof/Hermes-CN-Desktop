// @vitest-environment jsdom
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchJSON } from "@/lib/transport";
import { preloadRoute } from "@/lib/route-preload";
import {
  BOOT_PREWARM_CHUNKS,
  BOOT_PREWARM_DELAY_MS,
  HOVER_PREFETCH_DELAY_MS,
  createHoverPrefetchController,
  scheduleBootPrewarm,
  tier1ResourcesForPath,
} from "./route-prefetch";

vi.mock("@/lib/transport", () => ({
  fetchJSON: vi.fn(),
  raceAbort: vi.fn((promise: Promise<unknown>) => promise),
}));

vi.mock("@/lib/route-preload", () => ({
  preloadRoute: vi.fn(),
}));

const mockFetchJSON = vi.mocked(fetchJSON);
const mockPreloadRoute = vi.mocked(preloadRoute);

const TIER2_PATHS_PATTERN =
  /\/api\/providers\/oauth|local_gateways|coding_agents|environment_check|config_migration|provider-catalog|\/api\/messaging\/platforms/;

beforeEach(() => {
  vi.useFakeTimers();
  mockFetchJSON.mockReset().mockResolvedValue({} as never);
  mockPreloadRoute.mockReset();
  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode: "managed",
    backendReady: true,
    currentProfile: "default",
  };
});

afterEach(() => {
  vi.useRealTimers();
  delete window.__HERMES_RUNTIME__;
  delete window.hermesDesktop;
});

describe("route-prefetch hover-intent debounce & Tier-2 guardrail", () => {
  it("preloads JS chunk immediately on hover, waits 75ms before Tier-1 prefetch, and cancels on leave", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const controller = createHoverPrefetchController(qc, () => "default");

    controller.enter("/models");
    expect(mockPreloadRoute).toHaveBeenCalledWith("/models");
    expect(mockFetchJSON).not.toHaveBeenCalled();

    // Pointer leaves before 75ms settle -> zero backend requests.
    vi.advanceTimersByTime(HOVER_PREFETCH_DELAY_MS - 10);
    controller.cancel("/models");
    vi.advanceTimersByTime(200);
    expect(mockFetchJSON).not.toHaveBeenCalled();

    // Pointer settles for >= 75ms -> fires Tier-1 queries only.
    controller.enter("/models");
    vi.advanceTimersByTime(HOVER_PREFETCH_DELAY_MS);
    const urls = mockFetchJSON.mock.calls.map(([path]) => String(path));
    expect(urls).toEqual(["/api/config", "/api/env", "/api/model/info"]);
    expect(urls.some((url) => TIER2_PATHS_PATTERN.test(url))).toBe(false);
  });

  it("never prefetches Tier-2 external/OAuth/CLI/gateway probes on any sidebar route", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const controller = createHoverPrefetchController(qc, () => "default");
    const tier2Routes = [
      "/coding-agents",
      "/env",
      "/config-migration",
      "/im/feishu",
      "/console",
      "/background",
      "/backup",
    ];

    for (const route of tier2Routes) {
      expect(tier1ResourcesForPath(route)).toEqual([]);
      controller.enter(route);
    }

    vi.advanceTimersByTime(500);
    // JS chunks preloaded for every route, zero backend/native probes triggered.
    expect(mockPreloadRoute).toHaveBeenCalledTimes(tier2Routes.length);
    expect(mockFetchJSON).not.toHaveBeenCalled();
  });

  it("runs 300ms idle boot prewarm for ONLY config, env, profiles and high-frequency chunks", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const cancel = scheduleBootPrewarm(qc, "default");

    // Nothing fires before 300ms.
    vi.advanceTimersByTime(BOOT_PREWARM_DELAY_MS - 1);
    expect(mockPreloadRoute).not.toHaveBeenCalled();
    expect(mockFetchJSON).not.toHaveBeenCalled();

    // Fires after 300ms + idle callback fallback.
    vi.advanceTimersByTime(10);
    expect(mockPreloadRoute.mock.calls.map(([path]) => path)).toEqual([...BOOT_PREWARM_CHUNKS]);
    const urls = mockFetchJSON.mock.calls.map(([path]) => String(path));
    expect(urls).toEqual(["/api/config", "/api/env", "/api/profiles", "/api/profiles/active"]);
    expect(urls.some((url) => TIER2_PATHS_PATTERN.test(url))).toBe(false);

    cancel();
  });

  it("skips boot prewarm when backend is not ready or cancelled before 300ms", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const cancel = scheduleBootPrewarm(qc, "default");
    vi.advanceTimersByTime(100);
    cancel();
    vi.advanceTimersByTime(500);
    expect(mockPreloadRoute).not.toHaveBeenCalled();
    expect(mockFetchJSON).not.toHaveBeenCalled();

    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "managed",
      backendReady: false,
      currentProfile: "default",
    };
    scheduleBootPrewarm(qc, "default");
    vi.advanceTimersByTime(500);
    expect(mockPreloadRoute).not.toHaveBeenCalled();
    expect(mockFetchJSON).not.toHaveBeenCalled();
  });
});
