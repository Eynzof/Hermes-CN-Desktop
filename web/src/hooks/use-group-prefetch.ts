import { useCallback, useContext, useEffect, useRef } from "react";
import { QueryClientContext, type QueryClient } from "@tanstack/react-query";
import { ProfilesListResponse } from "@hermes/protocol";
import { isDemoMode } from "@/demo/flag";
import { groupQueryKeys, loadLogDelta } from "@/hooks/use-group-chat";
import { getGatewayClient } from "@/lib/gateway-client";
import {
  fetchGroupCapabilities,
  fetchGroupRooms,
  fetchGroupState,
} from "@/lib/group-chat/client";
import {
  extractGroupRouteRoomId,
  groupRoomRoute,
} from "@/lib/group-route-memory";
import { CONFIG_GC_TIME_MS } from "@/lib/query-client";
import { preloadRoute } from "@/lib/route-preload";
import { runtime } from "@/lib/runtime";
import { fetchJSON } from "@/lib/transport";

export const GROUPS_PREWARM_DELAY_MS = 600;
export const GROUP_HOVER_PREFETCH_DELAY_MS = 75;

function canPrefetchGroups(): boolean {
  return !isDemoMode() && runtime.isBackendReady();
}

export function prefetchGroupMetadata(qc: QueryClient): void {
  if (!canPrefetchGroups()) return;
  void qc.prefetchQuery({
    queryKey: groupQueryKeys.capabilities,
    queryFn: fetchGroupCapabilities,
    staleTime: 30_000,
  });
  void qc.prefetchQuery({
    queryKey: groupQueryKeys.list,
    queryFn: fetchGroupRooms,
    staleTime: 30_000,
  });
  void qc.prefetchQuery({
    queryKey: ["profiles"],
    queryFn: async ({ signal }) => {
      const response = await fetchJSON("/api/profiles", { signal }, ProfilesListResponse);
      return response.profiles;
    },
    staleTime: 30_000,
    gcTime: CONFIG_GC_TIME_MS,
  });
}

export function prefetchGroupRoom(qc: QueryClient, roomId: string): void {
  if (!roomId || !canPrefetchGroups()) return;
  void qc.prefetchQuery({
    queryKey: groupQueryKeys.state(roomId),
    queryFn: () => fetchGroupState(roomId),
    staleTime: 10_000,
  });
  void qc.prefetchQuery({
    queryKey: groupQueryKeys.log(roomId),
    queryFn: () => loadLogDelta(qc, roomId),
    staleTime: Infinity,
  });
}

/**
 * Post-paint idle prewarm for `/groups`: warms `groups.capabilities`,
 * `groups.list`, and `profiles` once the workbench is idle and the gateway
 * socket is open. Never runs during Demo mode or before `backendReady`.
 */
export function scheduleGroupsIdlePrewarm(
  qc: QueryClient,
  delayMs = GROUPS_PREWARM_DELAY_MS,
): () => void {
  if (typeof window === "undefined" || !canPrefetchGroups()) {
    return () => {};
  }

  let cancelled = false;
  let idleHandle: number | null = null;
  let fallbackIdleTimer: ReturnType<typeof setTimeout> | null = null;
  let offState: (() => void) | null = null;

  const runWarmup = () => {
    if (cancelled || !canPrefetchGroups()) return;
    const client = getGatewayClient();
    if (client.state === "open") {
      prefetchGroupMetadata(qc);
      return;
    }
    offState = client.onState((state) => {
      if (cancelled || state !== "open") return;
      offState?.();
      offState = null;
      if (canPrefetchGroups()) {
        prefetchGroupMetadata(qc);
      }
    });
  };

  const delayTimer = setTimeout(() => {
    if (cancelled || !canPrefetchGroups()) return;
    const ric = (window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    }).requestIdleCallback;
    if (typeof ric === "function") {
      idleHandle = ric(runWarmup, { timeout: 1_500 });
    } else {
      fallbackIdleTimer = setTimeout(runWarmup, 0);
    }
  }, delayMs);

  return () => {
    cancelled = true;
    clearTimeout(delayTimer);
    if (idleHandle !== null) {
      const cic = (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
      cic?.(idleHandle);
      idleHandle = null;
    }
    if (fallbackIdleTimer !== null) {
      clearTimeout(fallbackIdleTimer);
      fallbackIdleTimer = null;
    }
    if (offState) {
      offState();
      offState = null;
    }
  };
}

/**
 * Debounced hover/focus prefetch handlers for group navigation entries and
 * sidebar room rows. Safe in isolated tests rendered without QueryClientProvider.
 */
export function useGroupPrefetchHandlers(delayMs = GROUP_HOVER_PREFETCH_DELAY_MS) {
  const queryClient = useContext(QueryClientContext);
  const timersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const cancel = useCallback((key?: string) => {
    const timers = timersRef.current;
    if (key === undefined) {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      return;
    }
    const existing = timers.get(key);
    if (existing !== undefined) {
      clearTimeout(existing);
      timers.delete(key);
    }
  }, []);

  useEffect(() => () => cancel(), [cancel]);

  const schedule = useCallback(
    (key: string, fn: () => void) => {
      if (!queryClient || !canPrefetchGroups()) return;
      cancel(key);
      const timer = setTimeout(() => {
        timersRef.current.delete(key);
        fn();
      }, delayMs);
      timersRef.current.set(key, timer);
    },
    [cancel, delayMs, queryClient],
  );

  const enterRoom = useCallback(
    (roomId: string) => {
      if (!roomId) return;
      preloadRoute(groupRoomRoute(roomId));
      schedule(`room:${roomId}`, () => {
        if (queryClient) prefetchGroupRoom(queryClient, roomId);
      });
    },
    [queryClient, schedule],
  );

  const cancelRoom = useCallback(
    (roomId: string) => {
      cancel(`room:${roomId}`);
    },
    [cancel],
  );

  const enterLauncher = useCallback(() => {
    preloadRoute("/groups");
    schedule("launcher", () => {
      if (queryClient) prefetchGroupMetadata(queryClient);
    });
  }, [queryClient, schedule]);

  const cancelLauncher = useCallback(() => {
    cancel("launcher");
  }, [cancel]);

  const enterGroupsNav = useCallback(
    (destPath: string) => {
      preloadRoute(destPath);
      schedule("nav", () => {
        if (!queryClient) return;
        prefetchGroupMetadata(queryClient);
        const roomId = extractGroupRouteRoomId(destPath);
        if (roomId) prefetchGroupRoom(queryClient, roomId);
      });
    },
    [queryClient, schedule],
  );

  const cancelGroupsNav = useCallback(() => {
    cancel("nav");
  }, [cancel]);

  return {
    enterRoom,
    cancelRoom,
    enterLauncher,
    cancelLauncher,
    enterGroupsNav,
    cancelGroupsNav,
  };
}
