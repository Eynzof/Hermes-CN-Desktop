import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { SessionSummary } from "@hermes/protocol";
import { prefetchSessionMessages } from "@/hooks/use-sessions";
import { preloadRoute } from "@/lib/route-preload";

export const HOVER_PREFETCH_DWELL_MS = 150;

export function useSidebarHoverPrefetch({
  asideRef,
  queryClient,
  ownerOf,
}: {
  asideRef: RefObject<HTMLElement | null>;
  queryClient: QueryClient;
  ownerOf: (sess: SessionSummary) => string;
}) {
  const timerRef = useRef<number | null>(null);

  const cancelHoverPrefetch = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    const aside = asideRef.current;
    if (!aside) return;
    aside.addEventListener("scroll", cancelHoverPrefetch, { passive: true, capture: true });
    return () => {
      aside.removeEventListener("scroll", cancelHoverPrefetch, { capture: true });
      cancelHoverPrefetch();
    };
  }, [asideRef, cancelHoverPrefetch]);

  const prewarmSession = useCallback(
    (sess: SessionSummary, immediate = false) => {
      if (immediate) {
        prefetchSessionMessages(queryClient, ownerOf(sess), sess.id, { immediate: true });
      } else {
        prefetchSessionMessages(queryClient, ownerOf(sess), sess.id);
      }
      preloadRoute("/tasks/detail");
    },
    [ownerOf, queryClient],
  );

  const handleHoverSession = useCallback(
    (sess: SessionSummary) => {
      cancelHoverPrefetch();
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        prewarmSession(sess, false);
      }, HOVER_PREFETCH_DWELL_MS);
    },
    [cancelHoverPrefetch, prewarmSession],
  );

  const handlePrewarmSession = useCallback(
    (sess: SessionSummary) => {
      cancelHoverPrefetch();
      prewarmSession(sess, true);
    },
    [cancelHoverPrefetch, prewarmSession],
  );

  return {
    cancelHoverPrefetch,
    handleHoverSession,
    handlePrewarmSession,
  };
}
