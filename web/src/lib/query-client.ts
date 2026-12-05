import { QueryClient } from "@tanstack/react-query";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      // Keep unmounted pages' data for 30 min (TanStack default: 5). Returning
      // to a session or settings page then paints from cache at once and
      // refreshes in the background instead of showing a skeleton (SWR).
      gcTime: 30 * 60_000,
      refetchOnWindowFocus: true,
      retry: 2,
    },
  },
});
