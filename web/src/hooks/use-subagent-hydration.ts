import { useCallback, useEffect, useMemo, useRef } from "react";
import { atom, useAtomValue, useSetAtom } from "jotai";
import { isAppVisible, subscribeAppVisibility } from "@/lib/app-visibility";
import { captureConnectionFence, isConnectionFenceValid } from "@/lib/connection-fence";
import { GatewayRpcError, getGatewayClient } from "@/lib/gateway-client";
import { explicitProfile } from "@/lib/session-profile";
import { requestSubagentList } from "@/lib/subagent-rpc";
import { gwConnectionAtom } from "@/stores/chat";
import { hydrateSubagentsAtom } from "@/stores/subagents";

const POST_ATTACH_RETRY_MS = 1_200;

export function subagentHydratedScopeKey(
  sessionId?: string | null,
  ownerProfile?: string | null,
): string | null {
  const sid = sessionId?.trim();
  if (!sid) return null;
  return `${explicitProfile(ownerProfile)}\0${sid}`;
}

/**
 * Per-(profile, sessionId) map recording whether the initial `subagent.list`
 * hydration probe has settled for that session scope.
 */
export const subagentHydratedScopesAtom = atom<Record<string, boolean>>({});

const FALSE_ATOM = atom(false);

export interface UseSubagentHydrationOptions {
  /** Live gateway session id (or persistent id once attached). */
  sessionId?: string | null;
  /** Session owner profile for cross-profile RPC scoping. */
  ownerProfile?: string | null;
  /** Disable hydration when the session is unattached or archived/locked. */
  enabled?: boolean;
}

function isPreAttachError(error: unknown): boolean {
  if (error instanceof GatewayRpcError && error.code === 4001) return true;
  const raw = error instanceof Error ? error.message : String(error ?? "");
  return /4001|not_found|not found|not owned/i.test(raw);
}

/**
 * Hydrate live & durable failed subagents via `subagent.list` whenever a session
 * is viewed, resumed, reconnected, or returns from hidden visibility.
 * Uses `BackendConnectionFence` + request sequencing to discard stale responses
 * across session switches/disconnects, retries once on pre-attach 4001/not_found,
 * exposes a per-(sessionId, ownerProfile) `hydrated` settled flag, and never
 * polls wastefully while hidden or disconnected.
 */
export function useSubagentHydration({
  sessionId,
  ownerProfile,
  enabled = true,
}: UseSubagentHydrationOptions) {
  const connectionState = useAtomValue(gwConnectionAtom);
  const hydrateSubagents = useSetAtom(hydrateSubagentsAtom);
  const setHydratedScopes = useSetAtom(subagentHydratedScopesAtom);
  const scopeKey = subagentHydratedScopeKey(sessionId, ownerProfile);
  const scopedHydratedAtom = useMemo(
    () =>
      scopeKey
        ? atom((get) => Boolean(get(subagentHydratedScopesAtom)[scopeKey]))
        : FALSE_ATOM,
    [scopeKey],
  );
  const hydrated = useAtomValue(scopedHydratedAtom);

  const reqSeqRef = useRef(0);
  const retryTimerRef = useRef<number | undefined>(undefined);
  const retriedOnceRef = useRef(false);
  const mountedRef = useRef(true);

  const markScopeSettled = useCallback(
    (sid: string, profile?: string | null) => {
      const key = subagentHydratedScopeKey(sid, profile);
      if (!key) return;
      setHydratedScopes((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
    },
    [setHydratedScopes],
  );

  const clearRetryTimer = useCallback(() => {
    if (retryTimerRef.current !== undefined) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = undefined;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      reqSeqRef.current += 1;
      clearRetryTimer();
    };
  }, [clearRetryTimer]);

  const runFetch = useCallback(
    async (allowRetry: boolean) => {
      const sid = sessionId?.trim();
      if (!enabled || !sid || connectionState !== "open" || !isAppVisible()) return;
      clearRetryTimer();
      const seq = (reqSeqRef.current += 1);
      const fence = captureConnectionFence();
      try {
        const snapshot = await requestSubagentList(sid, ownerProfile);
        if (
          !mountedRef.current ||
          reqSeqRef.current !== seq ||
          !isConnectionFenceValid(fence, { checkAttachmentGen: true })
        ) {
          return;
        }
        retriedOnceRef.current = false;
        hydrateSubagents({ sessionId: sid, ownerProfile, snapshot });
        markScopeSettled(sid, ownerProfile);
      } catch (error) {
        if (
          !mountedRef.current ||
          reqSeqRef.current !== seq ||
          !isConnectionFenceValid(fence, { checkAttachmentGen: true })
        ) {
          return;
        }
        // Right after WS reconnect, `subagent.list` can race `session.resume`.
        // Schedule one bounded retry so hydration settles once attach completes.
        if (allowRetry && !retriedOnceRef.current && isPreAttachError(error)) {
          retriedOnceRef.current = true;
          retryTimerRef.current = window.setTimeout(() => {
            retryTimerRef.current = undefined;
            if (!mountedRef.current || reqSeqRef.current !== seq) return;
            void runFetch(false);
          }, POST_ATTACH_RETRY_MS);
          return;
        }
        markScopeSettled(sid, ownerProfile);
      }
    },
    [
      clearRetryTimer,
      connectionState,
      enabled,
      hydrateSubagents,
      markScopeSettled,
      ownerProfile,
      sessionId,
    ],
  );

  const refresh = useCallback(() => runFetch(true), [runFetch]);

  useEffect(() => {
    retriedOnceRef.current = false;
    const sid = sessionId?.trim();
    if (!enabled || !sid || connectionState !== "open") {
      reqSeqRef.current += 1;
      clearRetryTimer();
      return;
    }

    if (isAppVisible()) {
      void runFetch(true);
    }

    const unsubVis = subscribeAppVisibility((visible) => {
      if (visible) {
        retriedOnceRef.current = false;
        void runFetch(true);
      } else {
        clearRetryTimer();
      }
    });

    const unsubEvents: Array<() => void> = [];
    try {
      const client = getGatewayClient();
      unsubEvents.push(
        client.on("gateway.ready", () => {
          retriedOnceRef.current = false;
          void runFetch(true);
        }),
        client.on("gateway.restored", (event) => {
          const restoredSid =
            (event.payload as { owner?: { session_id?: string } } | undefined)?.owner?.session_id ??
            event.session_id;
          if (!restoredSid || restoredSid === sid) {
            retriedOnceRef.current = false;
            void runFetch(false);
          }
        }),
      );
    } catch {
      // Isolated unit tests without a gateway client degrade cleanly.
    }

    return () => {
      reqSeqRef.current += 1;
      clearRetryTimer();
      unsubVis();
      for (const unsub of unsubEvents) unsub();
    };
  }, [clearRetryTimer, connectionState, enabled, ownerProfile, runFetch, sessionId]);

  return { refresh, hydrated };
}
