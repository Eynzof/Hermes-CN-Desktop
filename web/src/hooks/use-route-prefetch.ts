import { useCallback, useContext, useEffect, useRef } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useActiveProfileName } from "@/hooks/use-profiles";
import {
  createHoverPrefetchController,
  type HoverPrefetchController,
} from "@/lib/route-prefetch";

export interface RoutePrefetchHandlers {
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onFocus: () => void;
  onBlur: () => void;
}

/**
 * Shared sidebar hover/focus intent hook:
 * - Preloads the route JS chunk immediately on mouseenter/focus.
 * - Prefetches lightweight Tier-1 data after a 75 ms hover-intent settle.
 * - Cancels pending timers cleanly on mouseleave, blur, or unmount.
 *
 * Uses `QueryClientContext` gracefully so isolated router-only tests without
 * a `QueryClientProvider` still preload chunks without throwing.
 */
export function useRoutePrefetchHandlers() {
  const queryClient = useContext(QueryClientContext);
  const profile = useActiveProfileName();
  const profileRef = useRef(profile);
  profileRef.current = profile;

  const controllerRef = useRef<HoverPrefetchController | null>(null);
  const clientRef = useRef(queryClient);
  if (!controllerRef.current || clientRef.current !== queryClient) {
    controllerRef.current?.cancel();
    clientRef.current = queryClient;
    controllerRef.current = createHoverPrefetchController(
      queryClient,
      () => profileRef.current,
    );
  }

  useEffect(() => () => {
    controllerRef.current?.cancel();
  }, []);

  return useCallback((path: string): RoutePrefetchHandlers => ({
    onMouseEnter: () => controllerRef.current?.enter(path),
    onMouseLeave: () => controllerRef.current?.cancel(path),
    onFocus: () => controllerRef.current?.enter(path),
    onBlur: () => controllerRef.current?.cancel(path),
  }), []);
}
