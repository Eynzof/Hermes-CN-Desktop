import { QueryClient } from "@tanstack/react-query";

/**
 * Extended inactive cache retention (30 min) for small, bounded configuration,
 * catalog, and metadata queries so revisiting settings pages stays warm in RAM
 * without inflating memory for large session logs or message histories.
 */
export const CONFIG_GC_TIME_MS = 30 * 60_000;

export const queryClient = new QueryClient({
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
