import { sessionOwnerKey } from "./connection-scope";
import type { GatewayEvent } from "@hermes/protocol";
import type { getDefaultStore } from "jotai";
import { getGatewayClient } from "@/lib/gateway-client";
import { eventReplayEpoch } from "@hermes/gateway-client";
import { resolvePersistentSessionId, sessionAttachment } from "@/lib/session-map";
import { attachedSessionOwner, launchProfile } from "@/lib/session-profile";
import { extractRouteFromSessionPayload, extractRouteFromUpdatedEvent, extractRouteMismatch } from "@/lib/session-route";
import { activeAdmissions } from "@hermes/gateway-client";
import type { SessionResumeResult } from "@hermes/protocol";
import { chatRuntimeBySessionAtom, eventSeq, gwSessionIdAtom } from "@/stores/chat";
import {
  consumePendingRouteSubmission,
  mountedSessionOwnerAtom,
  readSessionRouteFromStore,
  recordSessionRouteAtom,
  setRouteMismatchAtom,
} from "@/stores/session-route";

export type RouteRuntimeStore = ReturnType<typeof getDefaultStore>;

/** Per-(profile, sessionId) resume sequence watermark to drop late stale catch-up route events (P1-4). */
const routeResumeWatermark = new Map<string, { seq: number; replayEpoch?: string }>();

function watermarkKey(profile: string, sessionId: string): string {
  return sessionOwnerKey(profile, sessionId);
}

export function recordRouteResumeWatermark(
  profile: string,
  sessionIds: readonly (string | undefined)[],
  seq: number | undefined,
  replayEpoch?: string,
): void {
  if (seq === undefined || !Number.isFinite(seq)) return;
  for (const raw of sessionIds) {
    const id = raw?.trim();
    if (!id) continue;
    routeResumeWatermark.set(watermarkKey(profile, id), { seq, replayEpoch });
  }
}

export function isStaleBeforeResumeWatermark(
  profile: string,
  sessionIds: readonly string[],
  seq: number | undefined,
  replayEpoch?: string,
): boolean {
  if (seq === undefined) return false;
  for (const id of sessionIds) {
    const mark = routeResumeWatermark.get(watermarkKey(profile, id));
    if (!mark) continue;
    // Different replay_epoch means a new epoch started; do not drop against the old epoch.
    if (mark.replayEpoch && replayEpoch && mark.replayEpoch !== replayEpoch) continue;
    if (seq <= mark.seq) return true;
  }
  return false;
}

export function __resetRouteResumeWatermarksForTests(): void {
  routeResumeWatermark.clear();
}

export function eventEnvelopeIdentity(event: GatewayEvent): {
  profile: string;
  replayEpoch?: string;
  subscriptionId?: string;
} {
  const outer = event as unknown as {
    profile?: unknown;
    subscription_id?: unknown;
  };
  return {
    profile: typeof outer.profile === "string" ? outer.profile.trim() : "",
    replayEpoch: eventReplayEpoch(event),
    subscriptionId:
      typeof outer.subscription_id === "string" && outer.subscription_id.trim()
        ? outer.subscription_id.trim()
        : undefined,
  };
}

export function mountedOwner(store: RouteRuntimeStore, sid: string, persistentId?: string): string | undefined {
  const mounted = store.get(mountedSessionOwnerAtom);
  if (mounted?.sessionIds.some((id) => id && (id === sid || id === persistentId))) return mounted.profile;
  if (store.get(gwSessionIdAtom) !== sid) return undefined;
  // Visiting a same-id copy changes the registry, not the running turn's owner.
  return store.get(chatRuntimeBySessionAtom)[sid]?.ownerProfile ??
    sessionAttachment(sid)?.owner ?? attachedSessionOwner(sid, persistentId);
}

/** Validate before coalescing (keyed only by sid), then recheck on delivery
 * in case the mounted session changed while the frame was buffered. */
export function resolveGatewayEventOwner(
  event: GatewayEvent,
  store: RouteRuntimeStore,
  expectedOwner?: string,
): string | undefined {
  const sid = event.session_id;
  if (!sid) return undefined;
  const { profile, replayEpoch, subscriptionId } = eventEnvelopeIdentity(event);
  const client = getGatewayClient();
  const tracked = client.resolveEventProfile?.(sid, replayEpoch, subscriptionId) ??
    (event.type === "session.replay_gap" && !subscriptionId ? client.resolveEventProfile?.(sid) : undefined);
  if (tracked && profile && tracked !== profile) return undefined;
  if (!tracked && (client.hasAmbiguousProfile?.(sid) ||
      (client.isCanonicalGateway && (replayEpoch || subscriptionId)))) return undefined;
  const persistentId = resolvePersistentSessionId(sid);
  const bound = mountedOwner(store, sid, persistentId) ?? expectedOwner;
  const owner = tracked || profile || bound || attachedSessionOwner(sid, persistentId) || launchProfile();
  if (bound && bound !== owner) return undefined;
  if (!tracked && client.isForeignEventForProfile?.(sid, owner, replayEpoch, subscriptionId)) return undefined;
  return owner;
}

export function isRouteMismatchFailureEvent(event: GatewayEvent): boolean {
  if (event.type !== "turn.failed" && event.type !== "error") return false;
  const payload =
    event.payload && typeof event.payload === "object"
      ? (event.payload as Record<string, unknown>)
      : {};
  const outer = event as unknown as {
    submission_id?: unknown;
    admission_id?: unknown;
    client_message_id?: unknown;
  };
  return Boolean(
    extractRouteMismatch({
      ...payload,
      ...(outer.submission_id !== undefined && payload.submission_id === undefined
        ? { submission_id: outer.submission_id }
        : {}),
      ...(outer.admission_id !== undefined && payload.admission_id === undefined
        ? { admission_id: outer.admission_id }
        : {}),
      ...(outer.client_message_id !== undefined && payload.client_message_id === undefined
        ? { client_message_id: outer.client_message_id }
        : {}),
    }),
  );
}

export function syncRouteFromGatewayEvent(
  event: GatewayEvent,
  store: RouteRuntimeStore,
  owner: string,
  staleRoute: boolean,
): "duplicate" | void {
  const sid = event.session_id;
  if (!sid) return;
  const payload =
    event.payload && typeof event.payload === "object"
      ? (event.payload as Record<string, unknown>)
      : {};
  const persistentId = resolvePersistentSessionId(sid);
  const sessionIds = persistentId && persistentId !== sid ? [sid, persistentId] : [sid];
  const outer = event as unknown as {
    submission_id?: unknown;
    admission_id?: unknown;
    client_message_id?: unknown;
  };
  if (event.type === "session.info") {
    if (staleRoute) return;
    const extracted = extractRouteFromSessionPayload(payload);
    if (extracted) {
      store.set(recordSessionRouteAtom, {
        profile: owner,
        sessionIds,
        route: extracted.route,
        fromWireRouteView: extracted.fromWireRouteView,
        origin: "ws_event",
      });
    }
    return;
  }

  if (event.type === "session.updated") {
    if (staleRoute) return;
    const existing = readSessionRouteFromStore(store, owner, sessionIds)?.route;
    const outcome = extractRouteFromUpdatedEvent(payload, existing);
    if (outcome?.route) {
      store.set(recordSessionRouteAtom, {
        profile: owner,
        sessionIds,
        route: outcome.route,
        fromWireRouteView: outcome.fromWireRouteView,
        origin: "ws_event",
      });
    }
    return;
  }

  if (event.type === "turn.failed" || event.type === "error") {
    const mismatch = extractRouteMismatch({
      ...payload,
      ...(outer.submission_id !== undefined && payload.submission_id === undefined
        ? { submission_id: outer.submission_id }
        : {}),
      ...(outer.admission_id !== undefined && payload.admission_id === undefined
        ? { admission_id: outer.admission_id }
        : {}),
      ...(outer.client_message_id !== undefined && payload.client_message_id === undefined
        ? { client_message_id: outer.client_message_id }
        : {}),
    });
    if (mismatch) {
      // H192 P1-1 / P1-3: Deduplicate settled claim failures BEFORE writing route
      // so a replayed/duplicate old claim never overwrites a newer same-revision route.
      const lookup = consumePendingRouteSubmission({
        profile: owner,
        sessionIds,
        submissionId: mismatch.submissionId,
        admissionId: mismatch.admissionId,
      });
      if (lookup === "duplicate") return "duplicate";
      const matched = lookup;
      if (!staleRoute) {
        store.set(recordSessionRouteAtom, {
          profile: owner,
          sessionIds,
          route: mismatch.actualRoute,
          fromWireRouteView: Boolean(mismatch.actualRoute.token),
          origin: "route_mismatch",
        });
      }
      if (matched && (matched.userMessageId || matched.assistantMessageId)) {
        store.set(chatRuntimeBySessionAtom, (state) => {
          const current = state[sid];
          if (!current) return state;
          const dropIds = new Set(
            [matched.userMessageId, matched.assistantMessageId].filter(
              (id): id is string => Boolean(id),
            ),
          );
          return {
            ...state,
            [sid]: {
              ...current,
              messages: current.messages.filter((m) => !dropIds.has(m.id)),
            },
          };
        });
      }
      store.set(setRouteMismatchAtom, {
        profile: owner,
        sessionId: persistentId ?? sid,
        expectedModel: matched?.expectedModel,
        expectedProvider: matched?.expectedProvider,
        expectedToken: matched?.expectedToken ?? mismatch.expectedToken,
        actualRoute: staleRoute
          ? readSessionRouteFromStore(store, owner, sessionIds)?.route ?? mismatch.actualRoute
          : mismatch.actualRoute,
        draft: matched?.draft,
        editParams: matched?.editParams,
        regenerateParams: matched?.regenerateParams,
        rewindCompleted: matched?.rewindCompleted,
        submittedText: matched?.submittedText,
        queuedEntryId: matched?.queuedEntryId,
        submissionId: matched?.submissionId ?? mismatch.submissionId,
        unmatchedClaim: !matched,
        actionKind: matched?.actionKind ?? "send",
        createdAt: Date.now(),
      });
    }
  }
}

export function buildResumeSessionInfoPayload(
  result: SessionResumeResult,
  owner: string,
  route: ReturnType<typeof extractRouteFromSessionPayload>,
): { hasActiveTurn: boolean; payload: Record<string, unknown> } {
  const running = result.running === true;
  const yolo = result.info?.yolo ?? result.yolo;
  const swarmMode = result.info?.swarm_mode ?? result.swarm_mode;
  const surfaceMode = result.session_surface_mode ?? result.info?.session_surface_mode;
  const hasActiveTurn = running || Boolean(result.active_turn) || activeAdmissions(result, owner).length > 0;
  return {
    hasActiveTurn,
    payload: {
      ...(surfaceMode ? { session_surface_mode: surfaceMode } : {}),
      ...(result.active_turn ? { active_turn: result.active_turn } : {}),
      ...(typeof result.queue_held === "boolean" ? { queue_held: result.queue_held } : {}),
      ...(Array.isArray(result.pending) ? { pending: result.pending } : {}),
      ...(result.partial ? { partial: true } : {}),
      ...(hasActiveTurn ? {
        running, turn_started_at: result.turn_started_at, pending: result.pending,
        execution_generation: result.execution_generation, authority_epoch: result.authority_epoch,
      } : {}),
      ...(typeof yolo === "boolean" ? { yolo } : {}),
      ...(swarmMode === "off" || swarmMode === "swarm" || swarmMode === "zerg"
        ? { swarm_mode: swarmMode }
        : {}),
      ...(route ? {
        model: route.route.model, provider: route.route.provider,
        ...(route.fromWireRouteView ? { route: route.route } : {}),
      } : {}),
    },
  };
}
