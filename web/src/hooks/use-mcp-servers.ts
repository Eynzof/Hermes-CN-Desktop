import { useQuery } from "@tanstack/react-query";
import { fetchJSON } from "@/lib/transport";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { withProfileQuery } from "@/lib/session-profile";
import { McpServersResponse } from "@hermes/protocol";

export function useMcpServers() {
  const profile = useActiveProfileName();
  return useQuery<McpServersResponse>({
    queryKey: ["mcp-servers", profile],
    queryFn: ({ signal }) =>
      fetchJSON(withProfileQuery("/api/mcp-servers", profile), { signal }, McpServersResponse),
    staleTime: 60_000,
  });
}
