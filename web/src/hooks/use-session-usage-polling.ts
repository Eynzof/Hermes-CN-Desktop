import { useCallback, useEffect, useRef, useState } from "react";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useQueryClient } from "@tanstack/react-query";
import { SessionUsageResult } from "@hermes/protocol";
import { getGatewayClient } from "@/lib/gateway-client";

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
  /** Kept for callers; live usage now arrives as `session.usage` events. */
  runtimeIsBusy: boolean;
  getSessionUsage: (sessionId: string) => Promise<SessionUsageResult>;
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
  getSessionUsage,
}: UseSessionUsagePollingParams) {
  const queryClient = useQueryClient();
  const profile = useActiveProfileName();
  const id = restSessionId ?? gatewaySessionId;
  const sessionKey = id && JSON.stringify([profile, id]);
  const [latest, setLatest] = useState<{ key: string; usage: SessionUsageResult } | null>(null);
  // Runtime ids the gateway said it no longer holds. A later send resumes the
  // conversation under a new runtime id, which is read normally.
  const goneRuntimeIds = useRef(new Set<string>());

  const setSessionUsage = useCallback((usage: SessionUsageResult) => {
    if (usageNeedsResume(usage)) {
      const goneId = (usage as { session_id?: unknown }).session_id;
      if (typeof goneId === "string" && goneId) goneRuntimeIds.current.add(goneId);
      return;
    }
    if (sessionKey) setLatest({ key: sessionKey, usage });
  }, [sessionKey]);
  const sessionUsage = latest && latest.key === sessionKey ? latest.usage : null;

  const readUsage = useCallback(async (gatewayId: string) => {
    if (goneRuntimeIds.current.has(gatewayId)) return;
    const usage = await getSessionUsage(gatewayId);
    if (usageNeedsResume(usage)) goneRuntimeIds.current.add(gatewayId);
    setSessionUsage(usage);
  }, [getSessionUsage, setSessionUsage]);

  useEffect(() => {
    if (!gatewaySessionId) return;
    let cancelled = false;
    if (goneRuntimeIds.current.has(gatewaySessionId)) return;
    getSessionUsage(gatewaySessionId)
      .then((usage) => {
        if (usageNeedsResume(usage)) goneRuntimeIds.current.add(gatewaySessionId);
        if (!cancelled) setSessionUsage(usage);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [gatewaySessionId, getSessionUsage, setSessionUsage]);

  useEffect(() => {
    if (!gatewaySessionId) return;
    return getGatewayClient().on("session.usage", (event) => {
      if (event.session_id !== gatewaySessionId) return;
      const payload =
        event.payload && typeof event.payload === "object"
          ? (event.payload as Record<string, unknown>)
          : {};
      const parsed = SessionUsageResult.safeParse(payload.usage);
      if (parsed.success) setSessionUsage(parsed.data);
    });
  }, [gatewaySessionId, setSessionUsage]);

  useEffect(() => {
    if (!gatewaySessionId) return;
    return getGatewayClient().on("message.complete", (event) => {
      if (event.session_id !== gatewaySessionId) return;
      const payload =
        event.payload && typeof event.payload === "object"
          ? (event.payload as Record<string, unknown>)
          : {};
      const parsed = SessionUsageResult.safeParse(payload.usage);
      if (parsed.success) {
        setSessionUsage(parsed.data);
      } else {
        void readUsage(gatewaySessionId).catch(() => {});
      }

      setTimeout(() => {
        void queryClient.invalidateQueries({
          queryKey: ["session-messages"],
          predicate: (q) => q.queryKey.includes(restSessionId),
        });
        void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      }, 500);
    });
  }, [gatewaySessionId, queryClient, readUsage, restSessionId, setSessionUsage]);

  const refreshUsage = useCallback(async (gatewayId: string) => {
    try { await readUsage(gatewayId); }
    catch { /* A failed read leaves the model available for retry. */ }
  }, [readUsage]);
  return [sessionUsage, setSessionUsage, refreshUsage] as const;
}
