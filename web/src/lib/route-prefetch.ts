import type { QueryClient } from "@tanstack/react-query";
import {
  ActiveProfileResponse,
  AnalyticsResponse,
  ConfigResponse,
  CronJobsResponse,
  EnvVarsResponse,
  McpServersFullResponse,
  MemoryProvidersResponse,
  ModelInfo,
  ProfileSoulResponse,
  ProfilesListResponse,
  SkillsResponse,
} from "@hermes/protocol";
import { analyticsPath } from "@/hooks/use-analytics";
import { fetchCronJobsAcrossProfiles } from "@/hooks/use-cron";
import { SOUL_STALE_TIME_MS } from "@/hooks/use-soul";
import { sessionStorageKey } from "@/lib/connection-scope";
import { getGatewayClient } from "@/lib/gateway-client";
import { CONFIG_GC_TIME_MS } from "@/lib/query-client";
import { preloadRoute } from "@/lib/route-preload";
import { runtime } from "@/lib/runtime";
import { isExplicitProfileRouting, withProfileQuery } from "@/lib/session-profile";
import { soulApiPath } from "@/lib/soul-commit";
import { isRouteUnsupportedError } from "@/lib/http-error";
import { fetchJSON, raceAbort } from "@/lib/transport";

export const HOVER_PREFETCH_DELAY_MS = 75;
export const BOOT_PREWARM_DELAY_MS = 300;
export const BOOT_PREWARM_CHUNKS = ["/models", "/skills", "/advanced"] as const;

export type Tier1Resource =
  | "config"
  | "env"
  | "model-info"
  | "profiles"
  | "skills"
  | "mcp-servers-full"
  | "cron-jobs"
  | "soul"
  | "memory"
  | "analytics";

const RemoteMemorySummarySchema = MemoryProvidersResponse.pick({
  active: true,
  builtin_files: true,
  pending_count: true,
}).partial();

export function normalizeRoutePath(rawPath: string): string {
  return rawPath.split(/[?#]/, 1)[0] || "/";
}

/**
 * Strictly Tier-1-only prefetch allowlist per route.
 *
 * Hard guardrail: NEVER prefetch Tier-2 external/OAuth/CLI/gateway probes
 * (`oauth-providers`, `local-gateways`, `coding-agents`, `environment-check`,
 * `config-migration`, remote provider catalogs, or `/api/messaging/platforms`)
 * on hover or boot.
 */
export function tier1ResourcesForPath(rawPath: string): readonly Tier1Resource[] {
  const path = normalizeRoutePath(rawPath);
  if (path === "/capabilities") return ["config", "model-info"];
  if (path === "/models" || path === "/models/auxiliary" || path === "/models/context") return ["config", "env", "model-info"];
  if (path === "/web" || path === "/browser" || path === "/vision" || path === "/image-gen" || path === "/voice") return ["config", "env"];
  if (path === "/env-vars") return ["env"];
  if (path === "/profiles" || path === "/profiles/new") return ["profiles"];
  if (path === "/skills") return ["skills"];
  if (path === "/mcp") return ["mcp-servers-full"];
  if (path === "/cron") return ["cron-jobs"];
  if (path === "/soul") return ["soul"];
  if (path === "/memory") return ["memory"];
  if (path === "/health") return ["config", "env", "model-info", "skills"];
  if (path === "/analytics") return ["analytics"];
  if (path === "/common" || path === "/security" || path === "/config") return ["config"];
  return [];
}

export function prefetchTier1Resource(
  qc: QueryClient,
  resource: Tier1Resource,
  profile: string,
): void {
  if (!runtime.isBackendReady()) return;

  switch (resource) {
    case "config":
      void qc.prefetchQuery({
        queryKey: ["config", profile],
        queryFn: ({ signal }) =>
          fetchJSON(withProfileQuery("/api/config", profile), { signal }, ConfigResponse),
        staleTime: 60_000,
        gcTime: CONFIG_GC_TIME_MS,
      });
      return;
    case "env":
      void qc.prefetchQuery({
        queryKey: ["env", profile],
        queryFn: ({ signal }) =>
          fetchJSON(withProfileQuery("/api/env", profile), { signal }, EnvVarsResponse),
        staleTime: 30_000,
        gcTime: CONFIG_GC_TIME_MS,
      });
      return;
    case "model-info":
      void qc.prefetchQuery({
        queryKey: ["model-info", profile],
        queryFn: ({ signal }) =>
          fetchJSON(withProfileQuery("/api/model/info", profile), { signal }, ModelInfo),
        staleTime: 15_000,
        gcTime: CONFIG_GC_TIME_MS,
      });
      return;
    case "profiles":
      void qc.prefetchQuery({
        queryKey: ["profiles"],
        queryFn: async ({ signal }) => {
          const response = await fetchJSON("/api/profiles", { signal }, ProfilesListResponse);
          return response.profiles;
        },
        staleTime: 30_000,
        gcTime: CONFIG_GC_TIME_MS,
      });
      void qc.prefetchQuery({
        queryKey: ["profile-active"],
        queryFn: ({ signal }) =>
          fetchJSON("/api/profiles/active", { signal }, ActiveProfileResponse),
        staleTime: 30_000,
        gcTime: CONFIG_GC_TIME_MS,
      });
      return;
    case "skills":
      void qc.prefetchQuery({
        queryKey: ["skills", profile],
        queryFn: ({ signal }) =>
          fetchJSON(withProfileQuery("/api/skills", profile), { signal }, SkillsResponse),
        staleTime: 30_000,
        gcTime: CONFIG_GC_TIME_MS,
      });
      return;
    case "mcp-servers-full":
      void qc.prefetchQuery({
        queryKey: ["mcp-servers-full", profile],
        queryFn: async ({ signal }) => {
          const response = await fetchJSON(
            withProfileQuery("/api/mcp/servers", profile),
            { signal },
            McpServersFullResponse,
          );
          return response.servers;
        },
        staleTime: 30_000,
        gcTime: CONFIG_GC_TIME_MS,
      });
      return;
    case "cron-jobs":
      void qc.prefetchQuery({
        queryKey: ["cron-jobs", profile],
        queryFn: ({ signal }) =>
          isExplicitProfileRouting() || getGatewayClient().isCanonicalGateway
            ? fetchCronJobsAcrossProfiles({ signal })
            : fetchJSON("/api/cron/jobs?profile=all", { signal }, CronJobsResponse),
        staleTime: 30_000,
      });
      return;
    case "soul":
      void qc.prefetchQuery({
        queryKey: ["soul", profile],
        queryFn: ({ signal }) =>
          fetchJSON(soulApiPath(profile), { signal }, ProfileSoulResponse),
        staleTime: SOUL_STALE_TIME_MS,
      });
      return;
    case "memory":
      if (runtime.isRemote()) {
        void qc.prefetchQuery({
          queryKey: [sessionStorageKey("remote-memory-summary"), profile],
          queryFn: async ({ signal }) => {
            try {
              return await fetchJSON(
                withProfileQuery("/api/memory", profile),
                { signal },
                RemoteMemorySummarySchema,
              );
            } catch (error) {
              if (isRouteUnsupportedError(error)) {
                return null;
              }
              throw error;
            }
          },
          staleTime: 30_000,
        });
      } else if (typeof window !== "undefined" && typeof window.hermesDesktop?.readMemory === "function") {
        void qc.prefetchQuery({
          queryKey: ["memory", profile],
          queryFn: ({ signal }) => raceAbort(window.hermesDesktop!.readMemory!(), signal),
          staleTime: 30_000,
        });
      }
      return;
    case "analytics":
      void qc.prefetchQuery({
        queryKey: ["analytics", profile, 30],
        queryFn: ({ signal }) =>
          fetchJSON(analyticsPath(30, profile), { signal }, AnalyticsResponse),
        staleTime: 60_000,
      });
      return;
  }
}

export function prefetchRouteTier1(
  qc: QueryClient,
  rawPath: string,
  profile: string,
): void {
  if (!runtime.isBackendReady()) return;
  for (const resource of tier1ResourcesForPath(rawPath)) {
    prefetchTier1Resource(qc, resource, profile);
  }
}

export interface HoverPrefetchController {
  enter: (rawPath: string) => void;
  cancel: (rawPath?: string) => void;
}

/**
 * Coordinates instant JS chunk preload (`preloadRoute`) on hover/focus with a
 * debounced 75 ms hover-intent settle before firing lightweight Tier-1 queries.
 */
export function createHoverPrefetchController(
  qc: QueryClient | null | undefined,
  getProfile: () => string,
  delayMs = HOVER_PREFETCH_DELAY_MS,
): HoverPrefetchController {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  const cancel = (rawPath?: string) => {
    if (rawPath === undefined) {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      return;
    }
    const key = normalizeRoutePath(rawPath);
    const existing = timers.get(key);
    if (existing !== undefined) {
      clearTimeout(existing);
      timers.delete(key);
    }
  };

  const enter = (rawPath: string) => {
    preloadRoute(rawPath);
    if (!qc) return;
    const key = normalizeRoutePath(rawPath);
    if (tier1ResourcesForPath(key).length === 0) return;
    cancel(key);
    const timer = setTimeout(() => {
      timers.delete(key);
      prefetchRouteTier1(qc, key, getProfile());
    }, delayMs);
    timers.set(key, timer);
  };

  return { enter, cancel };
}

/**
 * Post-paint idle warmup: waits 300 ms after AppShell mount, then uses
 * `requestIdleCallback` (with `setTimeout` fallback) to warm ONLY lightweight
 * Tier-1 queries (`config`, `env`, `profiles`) and high-frequency route chunks
 * (`/models`, `/skills`, `/advanced`) when the backend is ready.
 */
export function scheduleBootPrewarm(
  qc: QueryClient,
  profile: string,
  delayMs = BOOT_PREWARM_DELAY_MS,
): () => void {
  if (typeof window === "undefined" || !runtime.isBackendReady()) {
    return () => {};
  }

  let cancelled = false;
  let idleHandle: number | null = null;
  let fallbackIdleTimer: ReturnType<typeof setTimeout> | null = null;

  const runWarmup = () => {
    if (cancelled || !runtime.isBackendReady()) return;
    for (const chunkPath of BOOT_PREWARM_CHUNKS) {
      preloadRoute(chunkPath);
    }
    prefetchTier1Resource(qc, "config", profile);
    prefetchTier1Resource(qc, "env", profile);
    prefetchTier1Resource(qc, "profiles", profile);
  };

  const delayTimer = setTimeout(() => {
    if (cancelled || !runtime.isBackendReady()) return;
    const ric = (window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    }).requestIdleCallback;
    if (typeof ric === "function") {
      idleHandle = ric(runWarmup, { timeout: 1_000 });
    } else {
      fallbackIdleTimer = setTimeout(runWarmup, 0);
    }
  }, delayMs);

  return () => {
    cancelled = true;
    clearTimeout(delayTimer);
    if (idleHandle !== null) {
      const cic = (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
      cic?.(idleHandle);
      idleHandle = null;
    }
    if (fallbackIdleTimer !== null) {
      clearTimeout(fallbackIdleTimer);
      fallbackIdleTimer = null;
    }
  };
}
