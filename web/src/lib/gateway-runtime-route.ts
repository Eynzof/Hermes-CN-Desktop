import type { GatewayEvent } from "@hermes/protocol";
import type { getDefaultStore } from "jotai";
import { getGatewayClient } from "@/lib/gateway-client";
import { resolvePersistentSessionId } from "@/lib/session-map";
import { sessionProfileOf } from "@/lib/session-profile";
import {
  extractRouteFromSessionPayload,
  extractRouteFromUpdatedEvent,
  extractRouteMismatch,
} from "@/lib/session-route";
import { chatRuntimeBySessionAtom, eventSeq } from "@/stores/chat";
import {
  consumePendingRouteSubmission,
  readSessionRouteFromStore,
  recordSessionRouteAtom,
  setRouteMismatchAtom,
} from "@/stores/session-route";
import { activeProfileAtom } from "@/stores/ui";

export type RouteRuntimeStore = ReturnType<typeof getDefaultStore>;

/** Per-(profile, sessionId) resume sequence watermark to drop late stale catch-up route events (P1-4). */
const routeResumeWatermark = new Map<string, { seq: number; replayEpoch?: string }>();

function watermarkKey(profile: string, sessionId: string): string {
  return JSON.stringify([profile, sessionId]);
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
    replay_epoch?: unknown;
    subscription_id?: unknown;
  };
  return {
    profile: typeof outer.profile === "string" ? outer.profile.trim() : "",
    replayEpoch:
      typeof outer.replay_epoch === "string" && outer.replay_epoch.trim()
        ? outer.replay_epoch.trim()
        : undefined,
    subscriptionId:
      typeof outer.subscription_id === "string" && outer.subscription_id.trim()
        ? outer.subscription_id.trim()
        : undefined,
  };
}

/**
 * H192 P0-A: Check whether an event frame belongs to a DIFFERENT profile's
 * subscription for the same session_id than the currently mounted chat session.
 */
export function isForeignEventForMountedSession(
  event: GatewayEvent,
  store: RouteRuntimeStore,
  explicitMountedOwner?: string,
): boolean {
  const sid = event.session_id;
  if (!sid) return false;
  const { profile: eventProfile, replayEpoch, subscriptionId } = eventEnvelopeIdentity(event);
  const mountedOwner = explicitMountedOwner?.trim() || store.get(activeProfileAtom);
  if (eventProfile && mountedOwner && eventProfile !== mountedOwner) return true;
  const client = getGatewayClient();
  if (client.isForeignEventForProfile?.(sid, mountedOwner, replayEpoch, subscriptionId)) {
    return true;
  }
  return false;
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
): void {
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
  const {
    profile: eventProfile,
    replayEpoch: eventReplayEpoch,
    subscriptionId: eventSubscriptionId,
  } = eventEnvelopeIdentity(event);
  const client = getGatewayClient();
  // H192 P1-2: Real Core events carry replay_epoch/subscription_id (not profile).
  // Map back via CanonicalSessionTracker; never fall back to global latest owner on ambiguous IDs.
  const trackedOwner = client.resolveEventProfile?.(sid, eventReplayEpoch, eventSubscriptionId);
  const ambiguous = Boolean(!eventProfile && !trackedOwner && client.hasAmbiguousProfile?.(sid));
  if (ambiguous) return;
  const owner =
    eventProfile ||
    trackedOwner ||
    sessionProfileOf(sid) ||
    sessionProfileOf(persistentId) ||
    store.get(activeProfileAtom);
  const seq = eventSeq(event);

  if (event.type === "session.info") {
    if (isStaleBeforeResumeWatermark(owner, sessionIds, seq, eventReplayEpoch)) return;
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
    if (isStaleBeforeResumeWatermark(owner, sessionIds, seq, eventReplayEpoch)) return;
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
      if (lookup === "duplicate") return;
      const matched = lookup;
      store.set(recordSessionRouteAtom, {
        profile: owner,
        sessionIds,
        route: mismatch.actualRoute,
        fromWireRouteView: Boolean(mismatch.actualRoute.token),
        origin: "route_mismatch",
      });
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
        actualRoute: mismatch.actualRoute,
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
