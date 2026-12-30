import type { QueryClient } from "@tanstack/react-query";
import type { ModelOptionsResult } from "@hermes/protocol";
import { clearProviderListings } from "./provider-listings";

export const MODEL_OPTIONS_CACHE_TTL_MS = 5 * 60_000;
export const MODEL_OPTIONS_FALLBACK_TTL_MS = 2_500;

const PERSISTENT_NON_FALLBACK_WARNING_RE =
  /paste\s+\S+\s+to\s+(?:re)?activate|run\s+`?hermes\s+model`?|missing\s+usable\s+credentials|not\s+authenticated|aggregator\s+is\s+the\s+acting\s+model/i;

/**
 * Computes a stable signature for providers carrying a live-discovery fallback
 * warning. Ignores unauthenticated skeleton rows, virtual providers (MoA), and
 * static credential/billing hints so configuration-level notices never shorten
 * cache TTLs.
 */
export function fallbackWarningSignature(
  result: ModelOptionsResult | null | undefined,
): string {
  if (!result?.providers?.length) return "";
  const entries: string[] = [];
  for (const provider of result.providers) {
    const raw = provider as Record<string, unknown>;
    if (raw.authenticated === false) continue;
    if (raw.source === "virtual" || provider.slug.toLowerCase() === "moa") continue;
    const warning = typeof raw.warning === "string" ? raw.warning.trim() : "";
    if (!warning || PERSISTENT_NON_FALLBACK_WARNING_RE.test(warning)) continue;
    entries.push(`${provider.slug}:${warning}`);
  }
  if (entries.length === 0) return "";
  entries.sort();
  return entries.join("\n");
}

export function hasModelOptionsFallbackWarning(
  result: ModelOptionsResult | null | undefined,
): boolean {
  return fallbackWarningSignature(result).length > 0;
}

interface ModelOptionsCacheEntry {
  value?: ModelOptionsResult;
  fetchedAt?: number;
  promise?: Promise<ModelOptionsResult>;
  fallbackSignature?: string;
  consecutiveFallbacks?: number;
}

const cache = new Map<string, ModelOptionsCacheEntry>();
const invalidationListeners = new Set<(sessionId?: string) => void>();

export function subscribeModelOptionsInvalidation(
  listener: (sessionId?: string) => void,
): () => void {
  invalidationListeners.add(listener);
  return () => {
    invalidationListeners.delete(listener);
  };
}

function safeScopePart(value: string | undefined | null, fallback: string): string {
  const normalized = (value ?? "").trim();
  return encodeURIComponent(normalized || fallback);
}

export function backendScopeKey(): string {
  const runtime = typeof window !== "undefined" ? window.__HERMES_RUNTIME__ : undefined;
  const mode = runtime?.connectionMode ?? "managed";
  const baseUrl = runtime?.apiBaseUrl || runtime?.dashboardApiBaseUrl || "relative";
  const profile = runtime?.currentProfile || "default";
  return [mode, baseUrl, profile].map((part) => safeScopePart(part, "default")).join(":");
}

function cacheKey(sessionId?: string): string {
  const normalized = sessionId?.trim();
  const sessionScope = normalized ? `session:${normalized}` : "global";
  return `${backendScopeKey()}:${sessionScope}`;
}

export function invalidateModelOptionsCache(sessionId?: string): void {
  if (sessionId === undefined) {
    cache.clear();
  } else {
    cache.delete(cacheKey(sessionId));
  }
  for (const listener of [...invalidationListeners]) {
    listener(sessionId);
  }
}

/**
 * Evicts cached snapshot values without firing invalidation listeners so
 * in-place refreshes can bypass the cache without blanking the visible list.
 */
export function clearCachedModelOptionsValues(sessionId?: string): void {
  if (sessionId === undefined) {
    for (const [key, entry] of cache.entries()) {
      if (entry.promise) {
        cache.set(key, { promise: entry.promise });
      } else {
        cache.delete(key);
      }
    }
    return;
  }
  const key = cacheKey(sessionId);
  const entry = cache.get(key);
  if (!entry) return;
  if (entry.promise) {
    cache.set(key, { promise: entry.promise });
  } else {
    cache.delete(key);
  }
}

// Reset also cancels a first fetch that has not populated the query yet.
export function refreshModelOptions(client: QueryClient): Promise<void> {
  clearProviderListings(client);
  invalidateModelOptionsCache();
  return client.resetQueries({ queryKey: ["model-options"] });
}

export function getCachedModelOptions(
  sessionId: string | undefined,
  loader: () => Promise<ModelOptionsResult>,
  now = Date.now,
): Promise<ModelOptionsResult> {
  const key = cacheKey(sessionId);
  const cached = cache.get(key);
  const currentTime = now();
  const hasTransientFallback =
    Boolean(cached?.fallbackSignature) && (cached?.consecutiveFallbacks ?? 0) <= 1;
  const ttlMs = hasTransientFallback
    ? MODEL_OPTIONS_FALLBACK_TTL_MS
    : MODEL_OPTIONS_CACHE_TTL_MS;

  if (
    cached?.value &&
    cached.fetchedAt !== undefined &&
    currentTime - cached.fetchedAt < ttlMs
  ) {
    return Promise.resolve(cached.value);
  }

  if (cached?.promise) return cached.promise;

  // A caller already awaiting the old generation must also receive the refreshed catalog.
  function followCurrentLoad(): Promise<ModelOptionsResult> {
    if (cacheKey(sessionId) !== key) {
      throw new DOMException("模型服务已切换", "AbortError");
    }
    const current = cache.get(key);
    if (current?.promise) return current.promise;
    if (current?.value) return Promise.resolve(current.value);
    return getCachedModelOptions(sessionId, loader, now);
  }

  const prevSignature = cached?.fallbackSignature;
  const prevCount = cached?.consecutiveFallbacks ?? 0;
  const promise: Promise<ModelOptionsResult> = loader().then(
    (value) => {
      if (cache.get(key)?.promise !== promise) return followCurrentLoad();
      const nextSignature = fallbackWarningSignature(value);
      const consecutiveFallbacks = nextSignature
        ? prevSignature === nextSignature
          ? prevCount + 1
          : 1
        : 0;
      cache.set(key, {
        value,
        fetchedAt: now(),
        fallbackSignature: nextSignature || undefined,
        consecutiveFallbacks,
      });
      return value;
    },
    (error) => {
      if (cache.get(key)?.promise !== promise) return followCurrentLoad();
      cache.delete(key);
      throw error;
    },
  );
  cache.set(key, { ...cached, promise });
  return promise;
}
