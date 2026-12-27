import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { LocalDiscoveryResult } from "@hermes/protocol";
import { runtime } from "@/lib/runtime";
import { raceAbort } from "@/lib/transport";

const LOCAL_GATEWAYS_DISCOVERY_KEY = ["desktop-local-gateways-discover"] as const;

export function hasLocalGatewaysBridge(): boolean {
  return (
    typeof window !== "undefined" &&
    runtime.platform !== "web" &&
    runtime.getConnectionMode() !== "remote" &&
    Boolean(window.hermesDesktop?.localGatewaysDiscover)
  );
}

/** 本机 AI 网关、白名单环境变量 Key 与本地 CLI 存在性探测（只读、零密文；远程连接模式自动禁用）。 */
export function useLocalGatewaysDiscovery(enabled = true) {
  const isRemote = runtime.getConnectionMode() === "remote";
  const hasBridge = hasLocalGatewaysBridge();
  const query = useQuery<LocalDiscoveryResult>({
    queryKey: LOCAL_GATEWAYS_DISCOVERY_KEY,
    queryFn: ({ signal }) => raceAbort(window.hermesDesktop!.localGatewaysDiscover!(), signal),
    enabled: enabled && !isRemote && hasBridge,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });
  return { ...query, hasBridge };
}

export function useRefreshLocalGateways() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: LOCAL_GATEWAYS_DISCOVERY_KEY });
}
