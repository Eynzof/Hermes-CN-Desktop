import type { QueryClient } from "@tanstack/react-query";
import type { ModelOptionsResult } from "@hermes/protocol";
import { clearProviderListings } from "./provider-listings";

export const MODEL_OPTIONS_CACHE_TTL_MS = 5 * 60_000;
export const MODEL_OPTIONS_FALLBACK_TTL_MS = 2_500;

export function hasModelOptionsFallbackWarning(
  result: ModelOptionsResult | null | undefined,
): boolean {
  if (!result?.providers?.length) return false;
  return result.providers.some((provider) => {
    const warning = (provider as Record<string, unknown>).warning;
    return typeof warning === "string" && warning.trim().length > 0;
  });
}

interface ModelOptionsCacheEntry {
  value?: ModelOptionsResult;
  fetchedAt?: number;
  promise?: Promise<ModelOptionsResult>;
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
  const ttlMs = cached?.value && hasModelOptionsFallbackWarning(cached.value)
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

  const promise: Promise<ModelOptionsResult> = loader().then(
    (value) => {
      if (cache.get(key)?.promise !== promise) return followCurrentLoad();
      cache.set(key, { value, fetchedAt: now() });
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
