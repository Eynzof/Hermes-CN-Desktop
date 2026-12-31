import { useQuery } from "@tanstack/react-query";
import { fetchJSON } from "@/lib/transport";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { wireProfile } from "@/lib/session-profile";
import { AnalyticsResponse } from "@hermes/protocol";

export function analyticsPath(days: number, profile?: string | null): string {
  const params = new URLSearchParams({ days: String(days) });
  const wired = wireProfile(profile);
  if (wired) params.set("profile", wired);
  return `/api/analytics/usage?${params.toString()}`;
}

export function useAnalytics(days = 30, profileOverride?: string | null) {
  const activeProfile = useActiveProfileName();
  const profile = profileOverride?.trim() || activeProfile;
  return useQuery<AnalyticsResponse>({
    queryKey: ["analytics", profile, days],
    queryFn: ({ signal }) =>
      fetchJSON(analyticsPath(days, profile), { signal }, AnalyticsResponse),
    staleTime: 60_000,
    placeholderData: (prev, prevQuery) =>
      prevQuery?.queryKey?.[1] === profile ? prev : undefined,
  });
}
