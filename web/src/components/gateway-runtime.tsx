import { useContext, useEffect } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useStore } from "jotai";
import { acquireGatewayRuntime } from "@/lib/gateway-runtime";
import { queryClient as appQueryClient } from "@/lib/query-client";

/**
 * Root-mounted headless runtime host that holds an application-level lease on
 * the singleton GatewayRuntimeController (parallel to `<KanbanRuntime />`).
 * Keeps WebSocket event ingestion, delta coalescing, visibility resync, and
 * reconnect state alive across route changes and profile switches.
 */
export function GatewayRuntime() {
  const store = useStore();
  const queryClient = useContext(QueryClientContext) ?? appQueryClient;

  useEffect(() => acquireGatewayRuntime(store, queryClient), [queryClient, store]);

  return null;
}
