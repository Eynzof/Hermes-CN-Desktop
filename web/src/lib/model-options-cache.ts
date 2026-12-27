import type { QueryClient } from "@tanstack/react-query";
import type { ModelOptionsResult } from "@hermes/protocol";
import { clearProviderListings } from "./provider-listings";

export const MODEL_OPTIONS_CACHE_TTL_MS = 5 * 60_000;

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

  if (
    cached?.value &&
    cached.fetchedAt !== undefined &&
    currentTime - cached.fetchedAt < MODEL_OPTIONS_CACHE_TTL_MS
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
