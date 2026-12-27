import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { LocalSubscriptionPresenceResult } from "@hermes/protocol";
import { runtime } from "@/lib/runtime";
import { raceAbort } from "@/lib/transport";

const LOCAL_SUBSCRIPTIONS_DISCOVERY_KEY = ["desktop-local-subscriptions-discover"] as const;

export function hasLocalSubscriptionsBridge(): boolean {
  return (
    typeof window !== "undefined" &&
    runtime.platform !== "web" &&
    runtime.getConnectionMode() === "managed" &&
    Boolean(window.hermesDesktop?.localSubscriptionsDiscover)
  );
}

/**
 * 方案 A：仅在受管本地模式（Managed Local Mode）下静默执行零密钥 stat-only 本机订阅工具存在性探测。
 * 远程连接模式（Remote）与外接模式下彻底禁用并返回空状态。
 */
export function useLocalSubscriptionsDiscovery(enabled = true) {
  const queryClient = useQueryClient();
  const isManagedLocal = runtime.getConnectionMode() === "managed";
  const hasBridge = hasLocalSubscriptionsBridge();
  const query = useQuery<LocalSubscriptionPresenceResult>({
    queryKey: LOCAL_SUBSCRIPTIONS_DISCOVERY_KEY,
    queryFn: ({ signal }) => raceAbort(window.hermesDesktop!.localSubscriptionsDiscover!(false), signal),
    enabled: enabled && isManagedLocal && hasBridge,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });

  const forceRedetect = useCallback(async () => {
    if (!isManagedLocal || !hasBridge || !window.hermesDesktop?.localSubscriptionsDiscover) return;
    const fresh = await window.hermesDesktop.localSubscriptionsDiscover(true);
    queryClient.setQueryData(LOCAL_SUBSCRIPTIONS_DISCOVERY_KEY, fresh);
  }, [hasBridge, isManagedLocal, queryClient]);

  return {
    ...query,
    hasBridge,
    isManagedLocal,
    forceRedetect,
  };
}
