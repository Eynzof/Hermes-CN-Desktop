import { useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { useSetAtom } from "jotai";
import { activeSessionIdAtom } from "@/stores/ui";
import { holdFor, prefetchRoute, pushWithoutHold, ROUTE_HOLD_MS } from "@/lib/route-hold";

let openSeq = 0;

/**
 * Open a session the way spec §6 asks: start loading its history on press,
 * keep the current screen, and switch once — when the history is in cache, or
 * after ROUTE_HOLD_MS at the latest (then the detail page shows its own
 * loading state). A later press supersedes an earlier one that hasn't landed.
 *
 * The active-session atom drives DetailRoute directly (#53), so it must be
 * set at the same moment as the URL; setting it on press would swap the
 * conversation underneath the old URL before its data exists.
 *
 * prefetchRoute warms everything /tasks/:id needs (route chunk + history);
 * the push itself then skips the history-level hold so a slow load is only
 * waited for once.
 */
export function useOpenSession(holdMs = ROUTE_HOLD_MS) {
  const navigate = useNavigate();
  const setActiveId = useSetAtom(activeSessionIdAtom);
  return useCallback(
    (sessionId: string) => {
      const token = ++openSeq;
      const path = `/tasks/${sessionId}`;
      void holdFor(prefetchRoute(path), holdMs).then(() => {
        if (token !== openSeq) return;
        setActiveId(sessionId);
        pushWithoutHold(() => navigate(path));
      });
    },
    [holdMs, navigate, setActiveId],
  );
}
