import { useQuery } from "@tanstack/react-query";
import { fetchJSON } from "@/lib/transport";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { withProfileQuery } from "@/lib/session-profile";
import { LogsResponse } from "@hermes/protocol";

/** Refresh interval for live log views; paused while the window is hidden. */
export const LIVE_LOGS_INTERVAL_MS = 5_000;

export function useLogs(
  file = "agent",
  lines = 200,
  level?: string,
  component?: string,
  { live = false, profile: profileOverride }: { live?: boolean; profile?: string | null } = {},
) {
  const activeProfile = useActiveProfileName();
  const profile = profileOverride?.trim() || activeProfile;
  return useQuery<LogsResponse>({
    queryKey: ["logs", profile, file, lines, level, component],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ file, lines: String(lines) });
      if (level && level !== "ALL") params.set("level", level);
      if (component && component !== "all") params.set("component", component);
      return fetchJSON(
        withProfileQuery(`/api/logs?${params}`, profile),
        { signal },
        LogsResponse,
      );
    },
    staleTime: 5_000,
    refetchInterval: live ? LIVE_LOGS_INTERVAL_MS : false,
    placeholderData: (previousData, previousQuery) =>
      previousQuery?.queryKey?.[1] === profile ? previousData : undefined,
  });
}
