import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import type { PendingRouteView, RouteConflictView, RouteView, SessionDetail, SessionUsageResult } from "@hermes/protocol";
import type { ComposerModelSelection } from "@/components/chat/composer-types";
import { resolvePersistentSessionId } from "@/lib/session-map";
import {
  expectedRouteTokenOf,
  extractRouteFromSessionDetail,
  extractRouteFromUsage,
  pickAuthoritativeRoute,
  routeViewToSelection,
  RouteUnconfirmedError,
  synthesizeLegacyRouteView,
  type AuthoritativeRouteRecord,
} from "@/lib/session-route";
import {
  nextRouteObservationSeq,
  readSessionRouteRecord,
  sessionRouteByKeyAtom,
} from "@/stores/session-route";

const CONFIRM_MODEL_MS = 2000;

interface Confirmation {
  mounted: boolean;
  ready: boolean;
  waiters: Set<() => void>;
}

interface ModelSources {
  profile: string;
  sessionId?: string;
  gatewaySessionId?: string;
  sessionDetail?: SessionDetail;
  detailUpdatedAt?: number;
  /** Legacy compatibility fallback when callers pass an already-extracted detail selection. */
  detail?: ComposerModelSelection | null;
  history?: string;
  usage?: SessionUsageResult | null;
  switching?: boolean;
  supportsRouteGuard?: boolean;
  refresh: (gatewayId: string) => Promise<void>;
}

export interface SessionModelConfirmationResult {
  route: RouteView | null;
  model: ComposerModelSelection | null;
  pendingRoute: PendingRouteView | null;
  conflict: RouteConflictView | null;
  expectedRouteToken: string | undefined;
  status: "confirming" | "unknown" | "switching" | undefined;
  confirm: (connect: () => Promise<string>) => Promise<string>;
}

export function useSessionModelConfirmation({
  profile,
  sessionId,
  gatewaySessionId,
  sessionDetail,
  detailUpdatedAt,
  detail,
  history,
  usage,
  switching = false,
  supportsRouteGuard = false,
  refresh,
}: ModelSources): SessionModelConfirmationResult {
  const scope = useMemo<Confirmation>(() => ({ mounted: false, ready: false, waiters: new Set() }), [profile, sessionId]);
  const [pending, setPending] = useState<{ scope: Confirmation; status: "confirming" | "unknown" }>();
  const routeMap = useAtomValue(sessionRouteByKeyAtom);

  // Stamp observation order when prop inputs actually change so stale props never beat newer WS/RPC routes.
  const detailStampRef = useRef<{ scope: Confirmation; key: unknown; at: number; seq: number }>({
    scope,
    key: undefined,
    at: 0,
    seq: 0,
  });
  const detailPropKey = sessionDetail ?? detail ?? null;
  if (detailStampRef.current.scope !== scope || detailStampRef.current.key !== detailPropKey) {
    detailStampRef.current = {
      scope,
      key: detailPropKey,
      at: detailPropKey ? (detailUpdatedAt ?? Date.now()) : 0,
      seq: detailPropKey ? nextRouteObservationSeq() : 0,
    };
  }

  const usageStampRef = useRef<{ scope: Confirmation; key: unknown; at: number; seq: number }>({
    scope,
    key: undefined,
    at: 0,
    seq: 0,
  });
  if (usageStampRef.current.scope !== scope || usageStampRef.current.key !== usage) {
    usageStampRef.current = {
      scope,
      key: usage,
      at: usage ? Date.now() : 0,
      seq: usage ? nextRouteObservationSeq() : 0,
    };
  }

  const liveRecord = useMemo(
    () => readSessionRouteRecord(routeMap, profile, [gatewaySessionId, sessionId]),
    [gatewaySessionId, profile, routeMap, sessionId],
  );

  const detailRecord = useMemo<AuthoritativeRouteRecord | null>(() => {
    const extracted = extractRouteFromSessionDetail(sessionDetail);
    if (extracted) {
      return {
        route: extracted.route,
        fromWireRouteView: extracted.fromWireRouteView,
        origin: "rest_detail",
        observedAt: detailUpdatedAt ?? detailStampRef.current.at,
        observedSeq: detailStampRef.current.seq,
      };
    }
    if (detail?.model) {
      const synth = synthesizeLegacyRouteView({
        model: detail.model,
        provider: detail.provider,
        providerLabel: detail.providerName,
      });
      if (synth) {
        return {
          route: synth,
          fromWireRouteView: false,
          origin: "rest_detail",
          observedAt: detailUpdatedAt ?? detailStampRef.current.at,
          observedSeq: detailStampRef.current.seq,
        };
      }
    }
    return null;
  }, [detail, detailUpdatedAt, sessionDetail]);

  const usageRecord = useMemo<AuthoritativeRouteRecord | null>(() => {
    const extracted = extractRouteFromUsage(usage);
    if (!extracted) return null;
    return {
      route: extracted.route,
      fromWireRouteView: extracted.fromWireRouteView,
      origin: "rpc_stats",
      observedAt: usageStampRef.current.at,
      observedSeq: usageStampRef.current.seq,
    };
  }, [usage]);

  const historyRecord = useMemo<AuthoritativeRouteRecord | null>(() => {
    if (!history) return null;
    const synth = synthesizeLegacyRouteView({ model: history });
    if (!synth) return null;
    return {
      route: synth,
      fromWireRouteView: false,
      origin: "history_fallback",
      observedAt: 0,
      observedSeq: 0,
    };
  }, [history]);

  // Single server-authoritative resolution (no client pickedModel/overrides precedence,
  // no monotonic rank-3 lock). Newer revisions or live WS/RPC RouteViews immediately supersede REST detail.
  const winner = useMemo(
    () => pickAuthoritativeRoute([historyRecord, detailRecord, usageRecord, liveRecord]),
    [detailRecord, historyRecord, liveRecord, usageRecord],
  );

  const route = winner?.route ?? null;
  const model = useMemo(() => routeViewToSelection(route), [route]);
  const expectedRouteToken = useMemo(
    () => (winner?.fromWireRouteView ? expectedRouteTokenOf(route) : undefined),
    [route, winner?.fromWireRouteView],
  );
  const pendingRoute = route?.pending ?? null;
  const conflict = route?.conflict ?? null;

  // On route-guard-v1 gateways we require a server-authoritative token before sending.
  // On pre-P-209 legacy gateways we require an identified server model (never timeout-open).
  const isReady = Boolean(
    !switching && (supportsRouteGuard ? Boolean(expectedRouteToken) : Boolean(model?.model)),
  );

  useLayoutEffect(() => {
    scope.mounted = true;
    return () => {
      scope.mounted = false;
      scope.waiters.forEach((release) => release());
    };
  }, [scope]);

  useLayoutEffect(() => {
    scope.ready = isReady;
    if (isReady) {
      scope.waiters.forEach((release) => release());
      setPending((old) => (old?.scope === scope ? undefined : old));
    }
  });

  const confirm = useCallback(async (connect: () => Promise<string>): Promise<string> => {
    if (switching) {
      throw new RouteUnconfirmedError("正在切换模型，请等待切换完成后再发送。");
    }
    if (!sessionId || !scope.mounted || scope.ready) return connect();

    setPending({ scope, status: "confirming" });
    let finish!: () => void;
    const readyPromise = new Promise<void>((resolve) => { finish = resolve; });
    scope.waiters.add(finish);
    const timeout = window.setTimeout(() => {
      finish();
    }, CONFIRM_MODEL_MS);

    try {
      const gatewayId = await connect();
      if (!scope.mounted) return gatewayId;
      const resolvedPersistent = resolvePersistentSessionId(gatewayId);
      if (resolvedPersistent && resolvedPersistent !== sessionId && gatewayId !== sessionId) {
        return gatewayId;
      }
      if (!scope.ready) {
        void refresh(gatewayId).catch(() => {});
        await readyPromise;
      }
      if (scope.mounted && !scope.ready) {
        setPending({ scope, status: "unknown" });
        throw new RouteUnconfirmedError();
      }
      return gatewayId;
    } finally {
      window.clearTimeout(timeout);
      scope.waiters.delete(finish);
      if (scope.mounted) {
        setPending((old) => (old?.scope === scope && old.status === "confirming" ? undefined : old));
      }
    }
  }, [refresh, scope, sessionId, switching]);

  const status: SessionModelConfirmationResult["status"] = switching
    ? "switching"
    : !isReady && pending?.scope === scope
      ? pending.status
      : undefined;

  return {
    route,
    model,
    pendingRoute,
    conflict,
    expectedRouteToken,
    status,
    confirm,
  };
}

