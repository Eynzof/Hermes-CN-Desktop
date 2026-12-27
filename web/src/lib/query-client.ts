import { QueryClient } from "@tanstack/react-query";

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
