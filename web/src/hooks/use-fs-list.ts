import { useQuery } from "@tanstack/react-query";
import { withProfileQuery } from "@/lib/session-profile";
import { fetchJSON } from "@/lib/transport";
import { FsListResponse } from "@hermes/protocol";

export function useFsList(path: string, options?: { enabled?: boolean; profile?: string }) {
  const profile = options?.profile?.trim() || undefined;
  return useQuery({
    queryKey: ["fs-list", profile ?? "", path],
    queryFn: ({ signal }) =>
      fetchJSON(
        withProfileQuery(`/api/fs/list?path=${encodeURIComponent(path)}`, profile),
        { signal },
        FsListResponse,
      ),
    enabled: options?.enabled ?? true,
    staleTime: 0,
    refetchOnWindowFocus: false,
    gcTime: 30_000,
  });
}
