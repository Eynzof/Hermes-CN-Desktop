import { useCallback, useEffect, useRef, useState } from "react";
import { useSetAtom, useStore } from "jotai";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useQueryClient } from "@tanstack/react-query";
import { SessionUsageResult } from "@hermes/protocol";
import { getGatewayClient } from "@/lib/gateway-client";
import { resolveGatewayEventOwner } from "@/lib/gateway-runtime-route";
import { extractRouteFromUsage } from "@/lib/session-route";
import {
  currentRouteObservationSeq,
  readSessionRouteFromStore,
  recordSessionRouteAtom,
} from "@/stores/session-route";

/**
 * Core (P-103) answers `session.usage` for a runtime it already detached or
 * reaped with `{ needs_resume: true }` instead of an error. That is not a
 * usage figure: keep the last one and stop asking about that runtime.
 */
export function usageNeedsResume(value: unknown): boolean {
  return Boolean(
    value && typeof value === "object" && (value as { needs_resume?: unknown }).needs_resume === true,
  );
}

interface UseSessionUsagePollingParams {
  gatewaySessionId: string | undefined;
  restSessionId: string | undefined;
  /** Conversation owner profile (isolates cross-profile Bot Chats from ambient activeProfile). */
  ownerProfile?: string;
  /** Kept for callers; live usage now arrives as `session.usage` events. */
  runtimeIsBusy: boolean;
  getSessionUsage: (sessionId: string, ownerProfile?: string | null) => Promise<SessionUsageResult>;
}

/**
 * Session usage without polling (P0-6 / P1-4).
 *
 * - one read when the chat binds to a gateway runtime;
 * - `session.usage` events, which Core pushes about once a second while a
 *   turn's token counters grow (runtime cn.19 and later);
 * - the final figure from `message.complete`.
 *
 * The 5 s poll this replaces kept firing for runtimes the gateway had already
 * reaped, and each poll left a "session-scoped RPC rejected" warning in
 * gui.log.
 */
export function useSessionUsagePolling({
  gatewaySessionId,
  restSessionId,
  ownerProfile,
  getSessionUsage,
}: UseSessionUsagePollingParams) {
  const store = useStore();
  const queryClient = useQueryClient();
  const activeProfile = useActiveProfileName();
  const profile = ownerProfile?.trim() || activeProfile;
  const recordSessionRoute = useSetAtom(recordSessionRouteAtom);
  const id = restSessionId ?? gatewaySessionId;
  const sessionKey = id && JSON.stringify([profile, id]);
  const [latest, setLatest] = useState<{
    key: string;
    usage: SessionUsageResult;
    requestSeq?: number;
  } | null>(null);
  // Runtime ids the gateway said it no longer holds. A later send resumes the
  // conversation under a new runtime id, which is read normally.
  const goneRuntimeIds = useRef(new Set<string>());

  const setSessionUsage = useCallback((
    usage: SessionUsageResult,
    requestSeq?: number,
    options?: { fromTurnComplete?: boolean },
  ) => {
    if (usageNeedsResume(usage)) {
      const goneId = (usage as { session_id?: unknown }).session_id;
      if (typeof goneId === "string" && goneId) goneRuntimeIds.current.add(goneId);
      return;
    }
    const extracted = extractRouteFromUsage(usage);
    // `message.complete` carries the turn that just ended; without a wire RouteView, its
    // flat `usage.model` can lag behind a mid-turn deferred switch already pushed via WS.
    const existingLiveRoute = options?.fromTurnComplete
      ? readSessionRouteFromStore(store, profile, [gatewaySessionId, restSessionId])
      : null;
    const preserveLiveRoute = Boolean(
      options?.fromTurnComplete && !extracted?.fromWireRouteView && existingLiveRoute,
    );
    if (extracted && !preserveLiveRoute) {
      recordSessionRoute({
        profile,
        sessionIds: [gatewaySessionId, restSessionId],
        route: extracted.route,
        fromWireRouteView: extracted.fromWireRouteView,
        origin: "rpc_stats",
        ...(requestSeq !== undefined ? { requestSeq } : {}),
      });
    }
    const storedUsage = preserveLiveRoute
      ? { ...usage, model: undefined, provider: undefined }
      : usage;
    if (sessionKey) setLatest((previous) => {
      // A cold session.stats reply can carry routing but no measurement yet.
      // A new compaction invalidates measurements from the prior context.
      const prior = previous?.key === sessionKey ? previous.usage : undefined;
      if (requestSeq !== undefined && !storedUsage.context_used && prior?.context_used &&
          (storedUsage.compressions ?? 0) <= (prior.compressions ?? 0)) {
        return { key: sessionKey, requestSeq, usage: {
          ...storedUsage,
          context_used: prior.context_used,
          context_max: storedUsage.context_max || prior.context_max,
          compressions: storedUsage.compressions ?? prior.compressions,
        } };
      }
      return { key: sessionKey, usage: storedUsage, requestSeq };
    });
  }, [gatewaySessionId, profile, recordSessionRoute, restSessionId, sessionKey, store]);
  const sessionUsage = latest && latest.key === sessionKey ? latest.usage : null;
  const usageRequestSeq = latest && latest.key === sessionKey ? latest.requestSeq : undefined;

  const readUsage = useCallback(async (gatewayId: string) => {
    if (goneRuntimeIds.current.has(gatewayId)) return;
    const requestSeq = currentRouteObservationSeq();
    const usage = ownerProfile
      ? await getSessionUsage(gatewayId, ownerProfile)
      : await getSessionUsage(gatewayId);
    if (usageNeedsResume(usage)) goneRuntimeIds.current.add(gatewayId);
    setSessionUsage(usage, requestSeq);
  }, [getSessionUsage, ownerProfile, setSessionUsage]);

  useEffect(() => {
    if (!gatewaySessionId) return;
    let cancelled = false;
    if (goneRuntimeIds.current.has(gatewaySessionId)) return;
    const requestSeq = currentRouteObservationSeq();
    (ownerProfile ? getSessionUsage(gatewaySessionId, ownerProfile) : getSessionUsage(gatewaySessionId))
      .then((usage) => {
        if (usageNeedsResume(usage)) goneRuntimeIds.current.add(gatewaySessionId);
        if (!cancelled) setSessionUsage(usage, requestSeq);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [gatewaySessionId, getSessionUsage, ownerProfile, setSessionUsage]);

  useEffect(() => {
    if (!gatewaySessionId) return;
    return getGatewayClient().on("session.usage", (event) => {
      if (event.session_id !== gatewaySessionId || resolveGatewayEventOwner(event, store, profile) !== profile) return;
      const payload =
        event.payload && typeof event.payload === "object"
          ? (event.payload as Record<string, unknown>)
          : {};
      const parsed = SessionUsageResult.safeParse(payload.usage);
      if (parsed.success) setSessionUsage(parsed.data);
    });
  }, [gatewaySessionId, setSessionUsage, store, profile]);

  useEffect(() => {
    if (!gatewaySessionId) return;
    return getGatewayClient().on("message.complete", (event) => {
      if (event.session_id !== gatewaySessionId || resolveGatewayEventOwner(event, store, profile) !== profile) return;
      const payload =
        event.payload && typeof event.payload === "object"
          ? (event.payload as Record<string, unknown>)
          : {};
      const parsed = SessionUsageResult.safeParse(payload.usage);
      const hasPendingSwitch = Boolean(
        readSessionRouteFromStore(store, profile, [gatewaySessionId, restSessionId])?.route.pending,
      );
      if (parsed.success) {
        setSessionUsage(parsed.data, undefined, { fromTurnComplete: true });
        if (hasPendingSwitch && !parsed.data.route) {
          void readUsage(gatewaySessionId).catch(() => {});
        }
      } else {
        void readUsage(gatewaySessionId).catch(() => {});
      }

      setTimeout(() => {
        void queryClient.invalidateQueries({
          queryKey: ["session-messages"],
          predicate: (q) => q.queryKey.includes(restSessionId),
        });
        void queryClient.invalidateQueries({ queryKey: ["session"] });
        void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      }, 500);
    });
  }, [gatewaySessionId, queryClient, readUsage, restSessionId, setSessionUsage, store, profile]);

  const refreshUsage = useCallback(async (gatewayId: string) => {
    try { await readUsage(gatewayId); }
    catch { /* A failed read leaves the model available for retry. */ }
  }, [readUsage]);
  return [sessionUsage, setSessionUsage, refreshUsage, usageRequestSeq] as const;
}
