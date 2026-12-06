import { useEffect } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { fetchJSON } from "@/lib/transport";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { StatusResponse } from "@hermes/protocol";
import { runtime } from "@/lib/runtime";
import { getGatewayClient } from "@/lib/gateway-client";

/**
 * `/api/status` used to be polled every 15 s by every always-visible surface
 * (sidebar, status bar, version tag). What it shows changes when the backend
 * connection drops or comes back, which the gateway client reports at once,
 * so status refreshes on those transitions and otherwise only every 60 s as a
 * fallback for the messaging-gateway fields Core does not push (P0-6).
 */
export const STATUS_FALLBACK_INTERVAL_MS = 60_000;

let statusListeners = 0;
let stopStatusListener: (() => void) | null = null;

function retainStatusRefresh(qc: QueryClient): () => void {
  statusListeners += 1;
  if (statusListeners === 1) {
    let previous: string | null = null;
    const offState = getGatewayClient().onState((state) => {
      const settled = state === "open" ? "open" : state === "closed" || state === "error" ? "down" : null;
      if (!settled || settled === previous) return;
      const changed = previous !== null;
      previous = settled;
      if (changed) void qc.invalidateQueries({ queryKey: ["status"] });
    });
    const offReady = getGatewayClient().on("gateway.ready", () => {
      void qc.invalidateQueries({ queryKey: ["status"] });
    });
    stopStatusListener = () => {
      offState();
      offReady();
    };
  }
  return () => {
    statusListeners = Math.max(0, statusListeners - 1);
    if (statusListeners === 0) {
      stopStatusListener?.();
      stopStatusListener = null;
    }
  };
}

export function useStatus() {
  const profile = useActiveProfileName();
  const qc = useQueryClient();
  useEffect(() => retainStatusRefresh(qc), [qc]);
  return useQuery<StatusResponse>({
    queryKey: ["status", profile],
    queryFn: ({ signal }) => fetchJSON("/api/status", { signal }, StatusResponse),
    enabled: runtime.isBackendReady(),
    refetchInterval: STATUS_FALLBACK_INTERVAL_MS,
    staleTime: 10_000,
  });
}
