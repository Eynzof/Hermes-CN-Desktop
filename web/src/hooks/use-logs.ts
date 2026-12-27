import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { fetchJSON } from "@/lib/transport";
import { LogsResponse } from "@hermes/protocol";

/** Refresh interval for live log views; paused while the window is hidden. */
export const LIVE_LOGS_INTERVAL_MS = 5_000;

export function useLogs(
  file = "agent",
  lines = 200,
  level?: string,
  component?: string,
  { live = false }: { live?: boolean } = {},
) {
  return useQuery<LogsResponse>({
    queryKey: ["logs", file, lines, level, component],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ file, lines: String(lines) });
      if (level && level !== "ALL") params.set("level", level);
      if (component && component !== "all") params.set("component", component);
      return fetchJSON(`/api/logs?${params}`, { signal }, LogsResponse);
    },
    staleTime: 5_000,
    refetchInterval: live ? LIVE_LOGS_INTERVAL_MS : false,
    placeholderData: keepPreviousData,
  });
}
