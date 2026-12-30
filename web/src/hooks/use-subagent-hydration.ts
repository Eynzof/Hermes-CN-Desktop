import { useCallback, useEffect, useRef } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { isAppVisible, subscribeAppVisibility } from "@/lib/app-visibility";
import { requestSubagentList } from "@/lib/subagent-rpc";
import { gwConnectionAtom } from "@/stores/chat";
import { hydrateSubagentsAtom } from "@/stores/subagents";

export interface UseSubagentHydrationOptions {
  /** Live gateway session id (or persistent id once attached). */
  sessionId?: string | null;
  /** Session owner profile for cross-profile RPC scoping. */
  ownerProfile?: string | null;
  /** Disable hydration when the session is unattached or archived/locked. */
  enabled?: boolean;
}

/**
 * Hydrate live & durable failed subagents via `subagent.list` whenever a session
 * is viewed, resumed, reconnected, or returns from hidden visibility.
 * Never polls wastefully while hidden or disconnected.
 */
export function useSubagentHydration({
  sessionId,
  ownerProfile,
  enabled = true,
}: UseSubagentHydrationOptions) {
  const connectionState = useAtomValue(gwConnectionAtom);
  const hydrateSubagents = useSetAtom(hydrateSubagentsAtom);
  const reqSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      reqSeqRef.current += 1;
    };
  }, []);

  const refresh = useCallback(async () => {
    const sid = sessionId?.trim();
    if (!enabled || !sid || connectionState !== "open" || !isAppVisible()) return;
    const seq = (reqSeqRef.current += 1);
    try {
      const snapshot = await requestSubagentList(sid, ownerProfile);
      if (!mountedRef.current || reqSeqRef.current !== seq) return;
      hydrateSubagents({ sessionId: sid, snapshot });
    } catch {
      // Unattached session (4001) or older Core without subagent.list: degrade silently.
    }
  }, [connectionState, enabled, hydrateSubagents, ownerProfile, sessionId]);

  useEffect(() => {
    if (!enabled || !sessionId?.trim() || connectionState !== "open") return;
    if (isAppVisible()) {
      void refresh();
    }
    return subscribeAppVisibility((visible) => {
      if (visible) void refresh();
    });
  }, [connectionState, enabled, refresh, sessionId]);

  return { refresh };
}
