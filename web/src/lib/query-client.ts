import { QueryClient } from "@tanstack/react-query";

/**
 * Extended inactive cache retention (30 min) for small, bounded configuration,
 * catalog, and metadata queries so revisiting settings pages stays warm in RAM
 * without inflating memory for large session logs or message histories.
 */
export const CONFIG_GC_TIME_MS = 30 * 60_000;

export const liveQueryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: true,
      retry: 2,
      // Local Core dashboard (127.0.0.1 / embedded FFI) stays reachable even
      // when the OS reports offline (e.g., airplane mode with local models).
      networkMode: "always",
    },
    mutations: {
      networkMode: "always",
    },
  },
});

let demoQueryClient: QueryClient | null = null;
const queryClientListeners = new Set<() => void>();

export function getActiveQueryClient(): QueryClient {
  return demoQueryClient ?? liveQueryClient;
}

export function setDemoQueryClient(next: QueryClient | null): void {
  if (demoQueryClient === next) return;
  demoQueryClient = next;
  queryClientListeners.forEach((listener) => listener());
}

export function subscribeActiveQueryClient(listener: () => void): () => void {
  queryClientListeners.add(listener);
  return () => queryClientListeners.delete(listener);
}

/**
 * Transparent facade for imperative module-level callers (`kanban/api.ts`,
 * `stores/chat.ts`, `notifications.ts`, etc.). Always delegates to
 * `getActiveQueryClient()` with proper `this` binding so Demo Mode leaves
 * `liveQueryClient` completely untouched while remaining warm in RAM.
 */
export const queryClient: QueryClient = new Proxy(liveQueryClient, {
  get(_target, prop) {
    const active = getActiveQueryClient();
    const value = Reflect.get(active, prop, active);
    return typeof value === "function" ? value.bind(active) : value;
  },
  set(_target, prop, value) {
    return Reflect.set(getActiveQueryClient(), prop, value);
  },
  has(_target, prop) {
    return Reflect.has(getActiveQueryClient(), prop);
  },
  getPrototypeOf() {
    return QueryClient.prototype;
  },
});
