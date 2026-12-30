import { useEffect, useRef } from "react";
import { useAtomValue, useStore } from "jotai";
import { useQueryClient } from "@tanstack/react-query";
import { isAppVisible, subscribeAppVisibility } from "@/lib/app-visibility";
import { getGatewayClient } from "@/lib/gateway-client";
import { gwConnectionAtom } from "@/stores/chat";
import { resolveKnownProfileNames } from "@/stores/gateway-active-sessions";
import {
  clearSubagentRoster,
  refreshSubagentRosterForProfiles,
} from "@/stores/subagent-roster";

const ROSTER_POLL_INTERVAL_MS = 20_000;
const EVENT_DEBOUNCE_MS = 300;

/**
 * Keeps `subagentRosterByKeyAtom` synchronized for the left sidebar.
 * Refreshes on gateway open/ready, subagent lifecycle events (start/complete),
 * and a gentle visible-only fallback interval. Performs zero RPC calls while
 * disconnected or hidden.
 */
export function useSubagentRosterSync(enabled = true): void {
  const store = useStore();
  const queryClient = useQueryClient();
  const connectionState = useAtomValue(gwConnectionAtom);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!enabled) return;
    if (connectionState !== "open") {
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        clearSubagentRoster(store);
      }
      return;
    }
    wasOpenRef.current = true;

    let debounceTimer: number | undefined;
    let pollTimer: number | undefined;

    const runRefresh = () => {
      if (!isAppVisible()) return;
      const profiles = resolveKnownProfileNames(queryClient, store);
      void refreshSubagentRosterForProfiles(store, profiles);
    };

    const scheduleRefresh = () => {
      if (!isAppVisible()) return;
      if (debounceTimer !== undefined) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        debounceTimer = undefined;
        runRefresh();
      }, EVENT_DEBOUNCE_MS);
    };

    const stopPolling = () => {
      if (pollTimer !== undefined) {
        window.clearInterval(pollTimer);
        pollTimer = undefined;
      }
    };

    const startPolling = () => {
      stopPolling();
      if (!isAppVisible()) return;
      pollTimer = window.setInterval(runRefresh, ROSTER_POLL_INTERVAL_MS);
    };

    runRefresh();
    startPolling();

    const unsubVis = subscribeAppVisibility((visible) => {
      if (visible) {
        runRefresh();
        startPolling();
      } else {
        stopPolling();
        if (debounceTimer !== undefined) {
          window.clearTimeout(debounceTimer);
          debounceTimer = undefined;
        }
      }
    });

    let unsubEvents: Array<() => void> = [];
    try {
      const client = getGatewayClient();
      unsubEvents = [
        client.on("gateway.ready", scheduleRefresh),
        client.on("subagent.spawn_requested", scheduleRefresh),
        client.on("subagent.start", scheduleRefresh),
        client.on("subagent.complete", scheduleRefresh),
      ];
    } catch {
      // Isolated test renders without gateway client: no-op cleanly.
    }

    return () => {
      stopPolling();
      if (debounceTimer !== undefined) window.clearTimeout(debounceTimer);
      unsubVis();
      for (const unsub of unsubEvents) unsub();
    };
  }, [connectionState, enabled, queryClient, store]);
}
