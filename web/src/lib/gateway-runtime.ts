import type { QueryClient } from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import type { GatewayEvent } from "@hermes/protocol";
import { subscribeAppVisibility } from "@/lib/app-visibility";
import { getGatewayClient, parseGatewayFrameParams } from "@/lib/gateway-client";
import { runtime } from "@/lib/runtime";
import { parseGatewayResult } from "@/lib/gateway-result";
import { createDeltaCoalescer } from "@/lib/gateway-delta-coalescer";
import {
  isDefinitiveMissingSessionError,
  reattachAfterReconnect,
} from "@/lib/gateway-reconnect";
import { queryClient as appQueryClient } from "@/lib/query-client";
import { rememberSessionMapping, resolveGatewaySessionId, resolvePersistentSessionId } from "@/lib/session-map";
import { attachedSessionOwner, rememberSessionProfiles, sessionProfileOf, wireProfile } from "@/lib/session-profile";
import { gatewayEventChangesSessionList, invalidateSessionListQueries } from "@/lib/session-query-sync";
import { installVisibleResync } from "@/lib/visible-resync";
import { mirrorSessionWorkspaceMapping } from "@/lib/workspaces";
import {
  __resetRouteResumeWatermarksForTests,
  eventEnvelopeIdentity,
  isStaleBeforeResumeWatermark,
  mountedOwner,
  resolveGatewayEventOwner,
  isRouteMismatchFailureEvent,
  recordRouteResumeWatermark,
  syncRouteFromGatewayEvent,
} from "@/lib/gateway-runtime-route";
import { extractRouteFromSessionPayload } from "@/lib/session-route";
import { SessionResumeResult } from "@hermes/protocol";
import { mountedSessionOwnerAtom, recordSessionRouteAtom } from "@/stores/session-route";
import {
  applyGatewayEventAtom,
  chatRuntimeBySessionAtom,
  eventSeq,
  gwConnectionAtom,
  gwSessionIdAtom,
  markReplyIncompleteAtom,
  markStreamsReconnectingAtom,
  rebaseEventSeqAtom,
  resetChatSessionAtom,
  restorePendingPromptsAtom,
  terminateAllStreamsAtom,
  terminateSessionStreamAtom,
} from "@/stores/chat";
import { promptNoticesAtom } from "@/stores/prompt-recovery";
import { activeProfileAtom, activeSessionIdAtom } from "@/stores/ui";

export type JotaiStore = ReturnType<typeof getDefaultStore>;
export type GatewayConnectionState = ReturnType<typeof getGatewayClient>["state"];

interface GatewayRuntimeLease {
  store: JotaiStore;
  queryClient: QueryClient;
}

interface GatewayRuntimeBridge {
  leases: GatewayRuntimeLease[];
  unsubscribeState: () => void;
  unsubscribeAny: () => void;
  unsubscribeDisconnect: () => void;
  unsubscribeVisibleResync: () => void;
  flushPendingDeltas: () => void;
  /** Normal coalesced ingress path for live streaming deltas. */
  dispatchEvent: (event: GatewayEvent) => void;
  /** Immediate uncoalesced delivery (used by reconnect replay). */
  applyEvent: (event: GatewayEvent) => void;
}

interface ReplayResult {
  session_id?: unknown;
  events?: unknown;
  reset?: unknown;
  truncated?: unknown;
  last_sequence?: unknown;
}

const MAX_HELD_EVENTS = 2_000;

interface HeldEventBuffer {
  events: GatewayEvent[];
  overflowed: boolean;
  readers: number;
}

let runtimeBridge: GatewayRuntimeBridge | null = null;
let reattachInFlight = false;
const heldEvents = new Map<string, HeldEventBuffer>();

function primaryLease(bridge: GatewayRuntimeBridge | null): GatewayRuntimeLease {
  const first = bridge?.leases[0];
  if (first) return first;
  return { store: getDefaultStore(), queryClient: appQueryClient };
}

function applyGatewayEventAndSync(
  event: GatewayEvent,
  store: JotaiStore,
  queryClient: QueryClient,
): void {
  const owner = resolveGatewayEventOwner(event, store);
  const sid = event.session_id;
  if (sid && !owner) return;
  const staleRoute = Boolean(sid && owner && isStaleBeforeResumeWatermark(
    owner, [sid], eventSeq(event), eventEnvelopeIdentity(event).replayEpoch,
  ));
  if (owner && syncRouteFromGatewayEvent(event, store, owner, staleRoute) === "duplicate") return;
  store.set(applyGatewayEventAtom, event, staleRoute);
  if (gatewayEventChangesSessionList(event)) {
    void invalidateSessionListQueries(queryClient);
  }
  if (
    event.type === "session.updated" ||
    event.type === "message.complete" ||
    event.type === "error" ||
    event.type === "turn.failed"
  ) {
    void queryClient.invalidateQueries({ queryKey: ["session"] });
  }
  if (event.type === "message.complete") {
    const profileAtComplete = store.get(activeProfileAtom);
    // The kernel posts completion before its usage writer has necessarily flushed.
    setTimeout(() => void queryClient.invalidateQueries({ queryKey: ["analytics", profileAtComplete] }), 500);
  }
  if (
    event.type === "artifact.created" ||
    event.type === "artifact.updated" ||
    event.type === "artifact.deleted"
  ) {
    void queryClient.invalidateQueries({ queryKey: ["artifacts"] });
  }
}

function holdEvents(
  sessionId: string,
  ownerProfile: string,
): (targetSessionId?: string) => void {
  const key = JSON.stringify([ownerProfile, sessionId]);
  const buffer = heldEvents.get(key) ?? { events: [], overflowed: false, readers: 0 };
  buffer.readers++;
  heldEvents.set(key, buffer);
  let released = false;
  return (targetSessionId?: string) => {
    if (released) return;
    released = true;
    buffer.readers--;
    if (buffer.readers > 0 || heldEvents.get(key) !== buffer) return;
    heldEvents.delete(key);
    const { store, queryClient } = primaryLease(runtimeBridge);
    const activeId = targetSessionId || sessionId;
    const bound = mountedOwner(store, activeId, sessionId);
    if (bound && bound !== ownerProfile) return;
    if (buffer.overflowed) {
      store.set(markReplyIncompleteAtom, activeId);
      void queryClient.invalidateQueries({ queryKey: ["session-messages"] });
    }
    // omit_messages snapshots contain no text. Deduplicate against what was
    // actually reduced (including replay), never against snapshot.last_sequence.
    const seen = store.get(chatRuntimeBySessionAtom)[activeId]?.lastEventSeq;
    for (const event of buffer.events) {
      const owner = resolveGatewayEventOwner(event, store);
      if (owner !== ownerProfile) continue;
      const seq = eventSeq(event);
      if (seen !== undefined && seq !== undefined && seq <= seen && !isRouteMismatchFailureEvent(event)) continue;
      runtimeBridge?.dispatchEvent(event);
    }
  };
}

/** Normal opens can receive the first live frames before the resume RPC
 * returns too. Commit the snapshot/reset first, then release this owner's frames. */
export async function resumeMountedSession(
  store: JotaiStore,
  id: string,
  owner: string | undefined,
  commit: (result: SessionResumeResult) => void,
): Promise<string> {
  const mounted = store.get(mountedSessionOwnerAtom);
  const profile = wireProfile(owner);
  const routeOwner = owner ?? store.get(activeProfileAtom);
  const release = holdEvents(id, routeOwner);
  try {
    const result = parseGatewayResult(SessionResumeResult, await getGatewayClient().request("session.resume", {
      session_id: id,
      ...(profile ? { profile } : {}),
    }), "session.resume");
    const current = store.get(mountedSessionOwnerAtom);
    if ((mounted?.sessionIds.includes(id) && !current?.sessionIds.includes(id)) ||
        (current?.sessionIds.includes(id) && current.profile !== routeOwner)) {
      throw new Error("当前对话已切换");
    }
    if (extractRouteFromSessionPayload(result)) {
      recordRouteResumeWatermark(routeOwner, [id, result.session_id, result.resumed], result.last_sequence,
        typeof result.replay_epoch === "string" ? result.replay_epoch : undefined);
    }
    commit(result);
    release(result.session_id);
    return result.session_id;
  } finally {
    release();
  }
}

function applyMissedEvents(
  sessionId: string,
  replay: ReplayResult | undefined,
  resumedLastSeq?: number,
): void {
  const { store } = primaryLease(runtimeBridge);
  const reset = replay?.reset === true;
  if (reset) {
    const nextSeq =
      typeof replay?.last_sequence === "number"
        ? replay.last_sequence
        : typeof resumedLastSeq === "number"
          ? resumedLastSeq
          : 0;
    // Lower/rebase lastEventSeq to the resumed snapshot boundary before buffered
    // events from the new replay epoch are released so lower sequence numbers
    // are not dropped against the pre-reset high-water mark (#4).
    store.set(rebaseEventSeqAtom, { sessionId, lastEventSeq: nextSeq });
    return;
  }
  const usable =
    replay &&
    replay.session_id === sessionId &&
    Array.isArray(replay.events);
  if (!usable || replay.truncated === true) {
    store.set(markReplyIncompleteAtom, sessionId);
  }
  if (!usable) return;
  runtimeBridge?.flushPendingDeltas();
  for (const raw of replay.events as Record<string, unknown>[]) {
    const event = parseGatewayFrameParams(raw);
    const seq = eventSeq(event);
    const last = store.get(chatRuntimeBySessionAtom)[sessionId]?.lastEventSeq ?? 0;
    if (event.session_id === sessionId && seq !== undefined && seq > last) {
      if (runtimeBridge) {
        runtimeBridge.applyEvent(event);
      } else {
        applyGatewayEventAndSync(event, store, appQueryClient);
      }
    }
  }
}

function isTurnInFlight(status: string | undefined): boolean {
  return status === "streaming" || status === "connecting";
}

/**
 * Settle turns that finished while the transport was detached or the window was
 * hidden in the tray (F-19): invalidate history, then clear stale in-flight
 * runtime only if no newer turn activity arrived in the meantime.
 */
export async function settleTurnEndedWhileDetached(sessionIds: string[]): Promise<void> {
  const { store, queryClient } = primaryLease(runtimeBridge);
  const before = store.get(chatRuntimeBySessionAtom);
  const stale = [...new Set(sessionIds)]
    .filter((id) => isTurnInFlight(before[id]?.streamStatus))
    .map((id) => [id, before[id]!] as const);
  if (stale.length === 0) return;
  try {
    await queryClient.invalidateQueries({ queryKey: ["session-messages"] });
  } catch {
    // Still clear stale in-flight state even if history reload fails.
  }
  const after = store.get(chatRuntimeBySessionAtom);
  for (const [id, runtime] of stale) {
    const current = after[id];
    if (!current || !isTurnInFlight(current.streamStatus)) continue;
    if (
      current.activeAssistantId !== runtime.activeAssistantId ||
      current.turnStartedAt !== runtime.turnStartedAt ||
      current.updatedAt !== runtime.updatedAt
    ) {
      continue;
    }
    store.set(resetChatSessionAtom, id);
  }
}

/** Whether the active session should resync when the main window returns to foreground. */
export function activeSessionNeedsResync(): boolean {
  const { store } = primaryLease(runtimeBridge);
  const active = store.get(gwSessionIdAtom);
  if (!active) return false;
  if (isTurnInFlight(store.get(chatRuntimeBySessionAtom)[active]?.streamStatus)) return true;
  return Object.values(store.get(promptNoticesAtom)).some(
    (notice) => notice.sessionId === active && notice.status === "uncertain",
  );
}

/** Foreground resync after tray hide / visibility restore (F-19). */
export async function resyncActiveSessionAfterHidden(reason: string): Promise<void> {
  const client = getGatewayClient();
  const { queryClient } = primaryLease(runtimeBridge);
  if (client.state === "open") {
    await reattachActiveSessionAfterReconnect();
    void queryClient.invalidateQueries({ queryKey: ["session-messages"] });
    return;
  }
  if (client.state === "connecting") return;
  client.forceReconnect(`resync:${reason}`);
}

/**
 * Re-pin the active gateway session after transport reconnect or page refresh
 * by re-issuing `session.resume` with `since_seq` replay cursor.
 */
export async function reattachActiveSessionAfterReconnect(): Promise<void> {
  if (reattachInFlight) return;
  reattachInFlight = true;
  const { store, queryClient } = primaryLease(runtimeBridge);
  let replay: ReplayResult | undefined;
  let resumedLastSeq: number | undefined;
  let resumedReplayEpoch: string | undefined;
  let resumedYolo: boolean | undefined;
  let resumedRoute: ReturnType<typeof extractRouteFromSessionPayload> = null;
  let pendingPrompts: unknown;
  let failedSessionIds: string[] = [];
  let release: (targetSessionId?: string) => void = () => {};
  try {
    await reattachAfterReconnect({
      getActiveSessionId: () => store.get(gwSessionIdAtom),
      resolvePersistentId: (id) => resolvePersistentSessionId(id) ?? id,
      resolveOwner: (sid, id) => mountedOwner(store, sid, id) ?? attachedSessionOwner(sid, id),
      resume: async (persistentId, owner) => {
        const profile = wireProfile(owner);
        const client = getGatewayClient();
        const attachedId = store.get(gwSessionIdAtom);
        failedSessionIds = [attachedId, persistentId].filter((id): id is string => Boolean(id));
        const lastSeq = attachedId ? store.get(chatRuntimeBySessionAtom)[attachedId]?.lastEventSeq : undefined;
        if (attachedId) release = holdEvents(attachedId, owner ?? store.get(activeProfileAtom));
        const result = SessionResumeResult.parse(
          await client.request(
            "session.resume",
            {
              session_id: persistentId,
              ...(profile ? { profile } : {}),
              ...(lastSeq === undefined
                ? {}
                : {
                    since_seq: lastSeq,
                    since_session_id: attachedId,
                    // Canonical gateway tracks replay_epoch per session inside
                    // CanonicalSessionTracker; sending process-level client.replayEpoch
                    // causes Core to reject replay with a reset.
                    ...(!runtime.isNativeGateway() && client.replayEpoch
                      ? { epoch: client.replayEpoch }
                      : {}),
                  }),
            },
            { timeoutMs: 300_000 },
          ),
        );
        replay = (result as { replay?: ReplayResult }).replay;
        pendingPrompts = result.pending_prompts;
        resumedLastSeq = typeof result.last_sequence === "number" ? result.last_sequence : undefined;
        resumedReplayEpoch =
          typeof (result as unknown as { replay_epoch?: unknown }).replay_epoch === "string"
            ? (result as unknown as { replay_epoch: string }).replay_epoch
            : undefined;
        resumedYolo =
          typeof result.info?.yolo === "boolean"
            ? result.info.yolo
            : typeof result.yolo === "boolean"
              ? result.yolo
              : undefined;
        resumedRoute = extractRouteFromSessionPayload(result);
        return result;
      },
      onResumed: (gatewaySessionId, persistentId, pendingClarify, turnStartedAt, owner) => {
        const effectiveOwner = owner?.trim() || sessionProfileOf(persistentId);
        const mounted = mountedOwner(store, gatewaySessionId, persistentId);
        if (mounted && effectiveOwner && mounted !== effectiveOwner) return;
        rememberSessionProfiles([[gatewaySessionId, effectiveOwner]]);
        rememberSessionMapping(gatewaySessionId, persistentId);
        mirrorSessionWorkspaceMapping(gatewaySessionId, persistentId);
        store.set(gwSessionIdAtom, gatewaySessionId);
        const routeOwner = effectiveOwner ?? store.get(activeProfileAtom);
        if (resumedRoute) {
          recordRouteResumeWatermark(routeOwner, [gatewaySessionId, persistentId], resumedLastSeq, resumedReplayEpoch);
          store.set(recordSessionRouteAtom, {
            profile: routeOwner,
            sessionIds: [gatewaySessionId, persistentId],
            route: resumedRoute.route,
            fromWireRouteView: resumedRoute.fromWireRouteView,
            origin: "rpc_resume",
          });
        }
        applyMissedEvents(gatewaySessionId, replay, resumedLastSeq);
        if (replay?.reset === true || replay?.truncated === true) {
          void queryClient.invalidateQueries({ queryKey: ["session-messages"] });
        }
        // Apply the snapshot before releasing newer live settlements (seq > last_sequence).
        store.set(restorePendingPromptsAtom, gatewaySessionId, pendingClarify, pendingPrompts);
        if (turnStartedAt !== undefined || resumedYolo !== undefined || resumedRoute) {
          store.set(applyGatewayEventAtom, {
            type: "session.info",
            session_id: gatewaySessionId,
            payload: {
              ...(turnStartedAt !== undefined ? { running: true, turn_started_at: turnStartedAt } : {}),
              ...(resumedYolo !== undefined ? { yolo: resumedYolo } : {}),
              ...(resumedRoute ? {
                model: resumedRoute.route.model,
                provider: resumedRoute.route.provider,
                ...(resumedRoute.fromWireRouteView ? { route: resumedRoute.route } : {}),
              } : {}),
            },
          });
        }
        release(gatewaySessionId);
      },
      onTurnNotRunning: (previousGatewaySessionId, gatewaySessionId) => {
        void settleTurnEndedWhileDetached([previousGatewaySessionId, gatewaySessionId]);
      },
      onResumeFailed: (error) => {
        if (isDefinitiveMissingSessionError(error)) {
          if (failedSessionIds.length > 0) {
            for (const id of new Set(failedSessionIds)) {
              store.set(terminateSessionStreamAtom, id);
            }
          } else {
            store.set(terminateAllStreamsAtom);
          }
        }
      },
    });
  } finally {
    release();
    reattachInFlight = false;
    void queryClient.invalidateQueries({ queryKey: ["session-messages"] });
    void invalidateSessionListQueries(queryClient);
  }
}

/**
 * Ensure the application-level singleton GatewayRuntimeController is running.
 * Lives outside React component render cycles so route switches and profile
 * updates never tear down or re-arm reconnect state.
 */
export function ensureGatewayRuntime(): GatewayRuntimeBridge {
  if (runtimeBridge) return runtimeBridge;

  const bridge: GatewayRuntimeBridge = {
    leases: [],
    unsubscribeState: () => {},
    unsubscribeAny: () => {},
    unsubscribeDisconnect: () => {},
    unsubscribeVisibleResync: () => {},
    flushPendingDeltas: () => {},
    dispatchEvent: () => {},
    applyEvent: () => {},
  };

  const client = getGatewayClient();
  client.enableAutoReconnect();

  const deliver = (event: GatewayEvent) => {
    const { store, queryClient } = primaryLease(bridge);
    applyGatewayEventAndSync(event, store, queryClient);
  };

  const coalescer = createDeltaCoalescer(deliver);
  bridge.flushPendingDeltas = coalescer.flush;
  bridge.dispatchEvent = coalescer.dispatch;
  bridge.applyEvent = deliver;

  let needsResumeOnReopen = false;
  let isFirstConnect = true;

  bridge.unsubscribeState = client.onState((state) => {
    const seenStores = new Set<JotaiStore>();
    for (const lease of [...bridge.leases]) {
      if (seenStores.has(lease.store)) continue;
      seenStores.add(lease.store);
      lease.store.set(gwConnectionAtom, state);
    }
    if (seenStores.size === 0) {
      getDefaultStore().set(gwConnectionAtom, state);
    }

    const { store, queryClient } = primaryLease(bridge);
    if (state === "open") {
      void invalidateSessionListQueries(queryClient);
      if (isFirstConnect) {
        isFirstConnect = false;
        let restoredGwId = store.get(gwSessionIdAtom);
        if (!restoredGwId) {
          const activeId = store.get(activeSessionIdAtom);
          if (activeId) {
            restoredGwId = resolveGatewaySessionId(activeId) ?? null;
          }
        }
        if (restoredGwId) {
          void reattachActiveSessionAfterReconnect();
        }
      }
    }
    if (state === "open" && needsResumeOnReopen) {
      needsResumeOnReopen = false;
      void reattachActiveSessionAfterReconnect();
    }
  });

  bridge.unsubscribeAny = client.onAny((event) => {
    const owner = resolveGatewayEventOwner(event, primaryLease(bridge).store);
    if (event.session_id && !owner) return;
    const held = event.session_id && heldEvents.get(JSON.stringify([owner, event.session_id]));
    if (held) {
      if (held.events.length < MAX_HELD_EVENTS) {
        held.events.push(event);
      } else {
        held.overflowed = true;
      }
    } else {
      coalescer.dispatch(event);
    }
  });

  const desktop = typeof window !== "undefined" ? window.hermesDesktop : undefined;
  const onMainWindowShown = desktop?.onMainWindowShown?.bind(desktop);
  bridge.unsubscribeVisibleResync = installVisibleResync({
    subscribeVisibility: subscribeAppVisibility,
    onMainWindowShown,
    now: () => Date.now(),
    needsResync: activeSessionNeedsResync,
    resync: resyncActiveSessionAfterHidden,
  });

  bridge.unsubscribeDisconnect = client.on("gateway.disconnected", () => {
    coalescer.flush();
    needsResumeOnReopen = true;
    const { store } = primaryLease(bridge);
    store.set(markStreamsReconnectingAtom);
  });

  runtimeBridge = bridge;
  return bridge;
}

/**
 * Acquire a ref-counted lease on the application-level gateway runtime.
 *
 * Mounted once at app root (`<GatewayRuntime />`) so the runtime outlives route
 * transitions and profile switches; also acquired safely by `useGateway()` so
 * isolated component/hook tests without `<App />` automatically boot and tear
 * down the bridge without leaking listeners or dropping buffered deltas.
 */
export function acquireGatewayRuntime(
  store: JotaiStore = getDefaultStore(),
  queryClient: QueryClient = appQueryClient,
): () => void {
  const bridge = ensureGatewayRuntime();
  const lease: GatewayRuntimeLease = { store, queryClient };
  bridge.leases.push(lease);
  store.set(gwConnectionAtom, getGatewayClient().state);

  let released = false;
  return () => {
    if (released) return;
    released = true;

    const isLastLease =
      bridge.leases.length === 1 &&
      bridge.leases[0] === lease &&
      runtimeBridge === bridge;

    // Flush buffered deltas BEFORE dropping the final store binding so final
    // tokens are never lost during teardown.
    if (isLastLease) {
      bridge.flushPendingDeltas();
    }

    const index = bridge.leases.indexOf(lease);
    if (index >= 0) {
      bridge.leases.splice(index, 1);
    }

    if (bridge.leases.length === 0 && runtimeBridge === bridge) {
      bridge.unsubscribeState();
      bridge.unsubscribeAny();
      bridge.unsubscribeDisconnect();
      bridge.unsubscribeVisibleResync();
      getGatewayClient().disableAutoReconnect();
      runtimeBridge = null;
    }
  };
}

/** Diagnostic / test inspection helper for the active runtime lease count. */
export function getGatewayRuntimeLeaseCount(): number {
  return runtimeBridge?.leases.length ?? 0;
}

/** Test-only hard reset to isolate suites that invoke ensureGatewayRuntime() directly. */
export function __resetGatewayRuntimeForTests(): void {
  if (runtimeBridge) {
    runtimeBridge.flushPendingDeltas();
    runtimeBridge.unsubscribeState();
    runtimeBridge.unsubscribeAny();
    runtimeBridge.unsubscribeDisconnect();
    runtimeBridge.unsubscribeVisibleResync();
    runtimeBridge.leases.length = 0;
    runtimeBridge = null;
  }
  heldEvents.clear();
  __resetRouteResumeWatermarksForTests();
  reattachInFlight = false;
}
