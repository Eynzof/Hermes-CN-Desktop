import type { QueryClient } from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import type { GatewayEvent } from "@hermes/protocol";
import { gatewayConnectTimer, notePerfActivity } from "@/lib/telemetry-perf-probes";
import { subscribeAppVisibility } from "@/lib/app-visibility";
import { getGatewayClient, parseGatewayFrameParams } from "@/lib/gateway-client";
import { runtime } from "@/lib/runtime";
import { parseGatewayResult } from "@/lib/gateway-result";
import { createDeltaCoalescer } from "@/lib/gateway-delta-coalescer";
import {
  activeAdmissions,
  isDefinitiveMissingSessionError,
  reattachAfterReconnect,
} from "@hermes/gateway-client";
import { queryClient as appQueryClient } from "@/lib/query-client";
import {
  attachmentGeneration, detachGatewaySession, rememberSessionMapping, resolveGatewaySessionId,
  resolvePersistentSessionId, sessionAttachment,
} from "@/lib/session-map";
import { isServerRequestFrame, translateServerRequest } from "./gateway-server-requests";
import { historyFromSnapshot } from "./session-history";
import { eventReplayEpoch, type SessionOwner, type Frame } from "@hermes/gateway-client";
import { pausedDeliveriesAtom } from "@/stores/paused-deliveries";
import { sessionOwnerKey } from "@/lib/connection-scope";
import { attachedSessionOwner, getProfileSwitchGeneration, rememberSessionProfiles, wireProfile } from "@/lib/session-profile";
import { handleGatewaySessionListSync, invalidateSessionListQueries, resetSessionSyncOnGatewayDisconnect, resyncSessionWatchOnWake, syncSessionListsOnGatewayOpen, syncSessionTitle, teardownSessionWatchOnClose } from "@/lib/session-query-sync";
import { installVisibleResync } from "@/lib/visible-resync";
import { mirrorSessionWorkspaceMapping } from "@/lib/workspaces";
import {
  __resetRouteResumeWatermarksForTests,
  buildResumeSessionInfoPayload,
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
import { dispatchBtwCompleteEvent } from "@/stores/btw";
import {
  applyGatewayEventAtom,
  appendNoticeAtom,
  chatRuntimeBySessionAtom,
  eventSeq,
  gwConnectionAtom,
  gwSessionIdAtom,
  markReplyIncompleteAtom,
  markStreamsReconnectingAtom,
  rebaseEventSeqAtom,
  resetChatSessionAtom,
  restorePendingPromptsAtom,
  settleDetachedTurnAtom,
  terminateSessionStreamAtom,
} from "@/stores/chat";
import { stoppingTurnsAtom } from "@/stores/stopping-turn";
import { dispatchWikiToolCompleteEvent } from "@/stores/wiki-recall";
import { promptNoticesAtom } from "@/stores/prompt-recovery";
import { activeProfileAtom, activeSessionIdAtom } from "@/stores/ui";

export type JotaiStore = ReturnType<typeof getDefaultStore>;
export type GatewayConnectionState = ReturnType<typeof getGatewayClient>["state"];

interface GatewayRuntimeLease {
  store: JotaiStore;
  queryClient: QueryClient;
}

interface GatewayRuntimeBridge {
  client: ReturnType<typeof getGatewayClient>;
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
  cold?: boolean;
  session_id?: unknown;
  events?: unknown;
  reset?: unknown;
  truncated?: unknown;
  last_sequence?: unknown;
}

const MAX_HELD_EVENTS = 2_000;

interface HeldEventBuffer {
  events: GatewayEvent[];
  replayGap?: GatewayEvent;
  overflowed: boolean;
  readers: number;
}

let runtimeBridge: GatewayRuntimeBridge | null = null;
let resumeFlights = new WeakMap<JotaiStore, Map<string, Promise<SessionResumeResult>>>();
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
  const priorOwner = sid && store.get(chatRuntimeBySessionAtom)[sid]?.ownerProfile;
  if (priorOwner && priorOwner !== owner) return;
  if (event.type === "btw.complete" && owner) {
    dispatchBtwCompleteEvent(store, owner, event);
    return;
  }
  if (event.type === "session.title") {
    if (!owner || !sid || staleRoute) return;
    const binding = sessionAttachment(sid, owner);
    const payload = event.payload as { session_id?: unknown; title?: unknown } | undefined;
    const last = store.get(chatRuntimeBySessionAtom)[sid]?.lastEventSeq;
    const seq = eventSeq(event);
    // A profile inferred from the launch profile alone cannot authenticate
    // a rename. Require this connection's live -> stored binding as well.
    if (!binding || binding.persistentId !== payload?.session_id ||
        typeof payload.title !== "string" || !payload.title.trim() ||
        (seq !== undefined && last !== undefined && seq <= last)) return;
    syncSessionTitle(queryClient, owner, binding.persistentId, payload.title.trim());
  }
  if (owner && syncRouteFromGatewayEvent(event, store, owner, staleRoute) === "duplicate") return;
  store.set(applyGatewayEventAtom, event, staleRoute, owner);
  if (event.type === "tool.complete" && sid && owner && !staleRoute) {
    dispatchWikiToolCompleteEvent(store, owner, sid, store.get(chatRuntimeBySessionAtom)[sid]?.activeAssistantId, event.payload, eventSeq(event));
  }
  if (event.type === "session.replay_gap" && sid && owner) {
    // Capture the verified owner and alias before clearing the old binding.
    // The socket stays open when Core drops a slow consumer's subscription.
    const id = resolvePersistentSessionId(sid) ?? sid;
    const client = getGatewayClient();
    detachGatewaySession(sid, owner);
    if (client.hasWantedSession?.(sid, owner)) return;
    client.invalidateSessionReplay?.(sid, owner);
    if (client.state === "open" && (store.get(gwSessionIdAtom) === sid ||
        isTurnInFlight(store.get(chatRuntimeBySessionAtom)[sid]?.streamStatus))) {
      void requestReattach({ store, queryClient }, { sid, owner, id });
    } else {
      void queryClient.invalidateQueries({ queryKey: ["session-messages", owner, id] });
    }
    return;
  }
  handleGatewaySessionListSync(event, store, queryClient);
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
    setTimeout(() => void queryClient.invalidateQueries({ queryKey: ["analytics", profileAtComplete] }), 500);
    if (sid && owner) {
      const rt = store.get(chatRuntimeBySessionAtom)[sid];
      if (rt?.sessionSurfaceMode === "live_im") {
        void queryClient.invalidateQueries({ queryKey: ["session-messages", owner, resolvePersistentSessionId(sid) ?? sid], exact: true });
      }
    }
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
): (targetSessionId?: string, resumedReplayEpoch?: string, committed?: boolean) => void {
  const generation = attachmentGeneration();
  const key = JSON.stringify([generation, sessionOwnerKey(ownerProfile, sessionId)]);
  const buffer = heldEvents.get(key) ?? { events: [], overflowed: false, readers: 0 };
  buffer.readers++;
  heldEvents.set(key, buffer);
  let released = false;
  return (targetSessionId?: string, resumedReplayEpoch?: string, committed?: boolean) => {
    if (released) return;
    released = true;
    buffer.readers--;
    if (buffer.readers > 0 || heldEvents.get(key) !== buffer) return;
    heldEvents.delete(key);
    if (!committed || generation !== attachmentGeneration()) return;
    const { store, queryClient } = primaryLease(runtimeBridge);
    const activeId = targetSessionId || sessionId;
    const bound = mountedOwner(store, activeId, sessionId);
    if (bound && bound !== ownerProfile) return;
    const gap = buffer.replayGap;
    const gapEpoch = gap && eventReplayEpoch(gap);
    // A snapshot in a new epoch supersedes a gap from the old subscription.
    const outstandingGap = gap && !(gapEpoch && resumedReplayEpoch && gapEpoch !== resumedReplayEpoch);
    if (buffer.overflowed && !outstandingGap) {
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
    // Keep this control frame outside the live data cap and sequence filter.
    if (outstandingGap && resolveGatewayEventOwner(gap, store) === ownerProfile) {
      runtimeBridge?.dispatchEvent(gap);
    }
  };
}

function flightKey(id: string, profile: string): string {
  return JSON.stringify([attachmentGeneration(), getProfileSwitchGeneration(), sessionOwnerKey(profile, id)]);
}

/** Join a pending resume before using its route. Otherwise, only the current
 * socket's verified owner and subscription may skip a new resume. */
export function attachedSession(store: JotaiStore, id: string, owner: string): string | undefined {
  if (resumeFlights.get(store)?.has(flightKey(id, owner))) return undefined;
  const client = getGatewayClient();
  if (client.state !== "open" || client.socketOpen === false) return undefined;
  return resolveGatewaySessionId(id, gatewayId => {
    const binding = sessionAttachment(gatewayId, owner);
    if (binding?.owner !== owner || binding.persistentId !== id) return false;
    if (!client.isCanonicalGateway) return true;
    return Boolean(binding.subscriptionId &&
      client.resolveEventProfile?.(gatewayId, binding.replayEpoch, binding.subscriptionId) === owner);
  });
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
    if (!Array.isArray(replay.events) || !replay.events.length) return;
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
 * runtime only if the same turn is still active after the history fetch.
 */
export async function settleTurnEndedWhileDetached(
  sessionIds: string[],
  { store, queryClient } = primaryLease(runtimeBridge),
  historyKey: string[] = ["session-messages"],
): Promise<void> {
  const before = store.get(chatRuntimeBySessionAtom);
  const stale = [...new Set(sessionIds)]
    .filter((id) => isTurnInFlight(before[id]?.streamStatus))
    .map((id) => [id, before[id]!] as const);
  if (stale.length === 0) return;
  try {
    await queryClient.invalidateQueries({ queryKey: historyKey });
  } catch {
    // Still clear stale in-flight state even if history reload fails.
  }
  for (const [id, runtime] of stale) store.set(settleDetachedTurnAtom, id, runtime);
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
  if (client.state === "open") {
    await reattachActiveSessionAfterReconnect();
    return;
  }
  if (client.state === "connecting" || client.isAuthSuspended) return;
  client.forceReconnect(`resync:${reason}`);
}

/** Opens, inspectors and transport recovery share a transaction, including
 * holding early frames, replay, committing the snapshot and releasing frames. */
export function resumeMountedSession(
  store: JotaiStore, queryClient: QueryClient, id: string, owner: string | undefined, reconnectFrom?: string,
  background = false,
): Promise<SessionResumeResult> {
  const profile = owner ?? store.get(activeProfileAtom);
  const key = flightKey(id, profile);
  let flights = resumeFlights.get(store);
  if (!flights) {
    flights = new Map();
    resumeFlights.set(store, flights);
  }
  const inflight = flights.get(key);
  if (inflight) return inflight;
  const current = () => key === flightKey(id, profile);
  const pending = performResume({ store, queryClient }, id, profile, current, reconnectFrom, background)
    .finally(() => flights.delete(key));
  flights.set(key, pending);
  return pending;
}

async function performResume(
  lease: GatewayRuntimeLease, id: string, owner: string, current: () => boolean, reconnectFrom?: string,
  background = false, recovered?: Frame,
): Promise<SessionResumeResult> {
  const { store, queryClient } = lease;
  const mounted = store.get(mountedSessionOwnerAtom);
  const client = getGatewayClient();
  const previous = reconnectFrom ?? resolveGatewaySessionId(id, gid => {
    const existing = store.get(chatRuntimeBySessionAtom)[gid];
    return (existing?.ownerProfile ?? attachedSessionOwner(gid, id)) === owner;
  }) ?? id;
  const before = store.get(chatRuntimeBySessionAtom)[previous];
  const sameOwner = !before?.ownerProfile || before.ownerProfile === owner;
  const lastSeq = sameOwner ? before?.lastEventSeq : undefined;
  // A compressed physical ID and its logical replacement can both receive
  // live frames before the recovery transaction commits the new mapping.
  const aliases = new Set([previous, id]);
  if (typeof recovered?.session_id === "string") aliases.add(recovered.session_id);
  const releases = [...aliases].map(alias => holdEvents(alias, owner));
  let snapshot: SessionResumeResult | undefined;
  let committed = false;
  let refreshHistory = Boolean(reconnectFrom);
  let historyKey = client.isCanonicalGateway ? ["session-messages", owner, id] : ["session-messages"];
  const validate = () => {
    const live = store.get(mountedSessionOwnerAtom);
    if (recovered) {
      const bound = live?.sessionIds.includes(id) ? live.profile : store.get(chatRuntimeBySessionAtom)[previous]?.ownerProfile;
      if (!current() || (bound && bound !== owner)) throw new Error("当前对话已切换");
      return;
    }
    if (background) {
      const turn = store.get(chatRuntimeBySessionAtom)[previous];
      if (!current() || turn?.ownerProfile !== owner || !isTurnInFlight(turn.streamStatus) ||
          (live?.sessionIds.includes(id) && live.profile !== owner)) throw new Error("当前对话已切换");
      return;
    }
    if (!current() || (reconnectFrom && store.get(gwSessionIdAtom) !== reconnectFrom) ||
        (mounted?.sessionIds.includes(id) && !live) ||
        (live && (!live.sessionIds.includes(id) || live.profile !== owner))) {
      throw new Error("当前对话已切换");
    }
  };
  try {
    validate();
    await reattachAfterReconnect({
      getActiveSessionId: () => reconnectFrom && !background ? store.get(gwSessionIdAtom) : previous,
      resolvePersistentId: () => id,
      resolveOwner: () => owner,
      resume: async () => {
        const profile = wireProfile(owner);
        const raw = recovered ?? await client.request("session.resume", {
          session_id: id,
          ...(profile ? { profile } : {}),
          ...(lastSeq === undefined ? {} : {
            since_seq: lastSeq, since_session_id: previous,
            ...(!runtime.isNativeGateway() && client.replayEpoch ? { epoch: client.replayEpoch } : {}),
          }),
        }, { timeoutMs: 300_000 });
        validate();
        const result = parseGatewayResult(SessionResumeResult, raw, "session.resume");
        if ((result.profile && result.profile !== owner) || (client.state === "open" && client.socketOpen === false)) {
          throw new Error("当前对话已切换");
        }
        snapshot = result;
        return result;
      },
      onResumed: (gatewayId, persistentId) => {
        validate();
        const result = snapshot;
        if (!result) throw new Error("未收到对话快照");
        if (client.isCanonicalGateway) historyKey = ["session-messages", owner, persistentId];
        const replay = result.replay as ReplayResult | undefined;
        const paged = !replay?.cold && replay?.reset && Array.isArray(result.messages) && result.messages_omitted === false;
        const history = paged ? historyFromSnapshot(persistentId, owner, result.messages as Frame[]) : undefined;
        const route = extractRouteFromSessionPayload(result);
        const existing = store.get(chatRuntimeBySessionAtom)[gatewayId];
        if (existing?.ownerProfile && existing.ownerProfile !== owner) {
          store.get(stoppingTurnsAtom)[gatewayId]?.finish("finished");
          store.set(resetChatSessionAtom, gatewayId);
        }
        rememberSessionProfiles([[id, owner], [persistentId, owner], [gatewayId, owner]]);
        rememberSessionMapping(gatewayId, persistentId, owner, result);
        mirrorSessionWorkspaceMapping(gatewayId, persistentId, owner);
        if (!background || store.get(mountedSessionOwnerAtom)?.sessionIds.includes(id)) {
          store.set(gwSessionIdAtom, gatewayId);
        }
        if (route) {
          const ids = [id, gatewayId, persistentId];
          recordRouteResumeWatermark(owner, ids, result.last_sequence,
            typeof result.replay_epoch === "string" ? result.replay_epoch : undefined);
          store.set(recordSessionRouteAtom, {
            profile: owner, sessionIds: ids, route: route.route,
            fromWireRouteView: route.fromWireRouteView, origin: "rpc_resume",
          });
        }
        if (history) {
          void queryClient.cancelQueries({ queryKey: historyKey, exact: true });
          queryClient.setQueryData(historyKey, history);
          store.set(resetChatSessionAtom, gatewayId);
          refreshHistory = false;
        }
        if (!paged && !replay?.cold && (replay || (reconnectFrom && lastSeq !== undefined))) {
          applyMissedEvents(gatewayId, replay, result.last_sequence);
        }
        const { hasActiveTurn, payload: infoPayload } = buildResumeSessionInfoPayload(result, owner, route);
        store.set(applyGatewayEventAtom, { type: "session.info", session_id: gatewayId, payload: infoPayload }, false, owner);
        // Admit the new generation first. Otherwise the previous Stop gate
        // rejects its approval and clarification requests as late frames.
        const openCards = Array.isArray(result.open_requests) ? result.open_requests.flatMap(request => {
          if (!isServerRequestFrame(request) || request.params?.session_id !== gatewayId) return [];
          const card = translateServerRequest(request);
          return card ? [card.event] : [];
        }) : [];
        store.set(restorePendingPromptsAtom, gatewayId, result.pending_clarify, result.pending_prompts, openCards);
        if (paged || replay?.cold) applyMissedEvents(gatewayId, replay, result.last_sequence);
        if (Array.isArray(result.pending) && result.pending.some(item => item?.status === "unknown")) {
          store.set(appendNoticeAtom, { sessionId: gatewayId, level: "warning",
            text: "本轮执行结果未知，后续消息已暂停。请先核对会话记录。" });
        }
        if (!paged && hasActiveTurn && (!sameOwner || existing?.interrupted || !isTurnInFlight(existing?.streamStatus))) {
          historyKey = ["session-messages", owner, persistentId];
          refreshHistory = true;
        }
        committed = true;
      },
      onTurnNotRunning: (prev, next) => {
        // A snapshot requested before the next submit cannot end that submit.
        if (!sameOwner || !before || !isTurnInFlight(before.streamStatus)) return;
        const reply = before.messages.find(message => message.id === before.activeAssistantId);
        if (reply?.metadata?.clientMessageId && !reply.metadata.admissionId && !reply.metadata.gatewayTurnId &&
            !before.turnJoinedMidway) return; // submitted locally, not yet admitted
        const active = store.get(chatRuntimeBySessionAtom)[prev];
        if (active?.activeAssistantId !== before.activeAssistantId || active?.localPromptCount !== before.localPromptCount ||
            active?.turnStartedAt !== before.turnStartedAt) return;
        refreshHistory = false;
        void settleTurnEndedWhileDetached([prev, next], lease, historyKey);
      },
      onResumeFailed: error => { throw error; },
    });
    if (!snapshot || !committed) throw new Error("当前对话已切换");
    return snapshot;
  } finally {
    const epoch = committed && typeof snapshot?.replay_epoch === "string" ? snapshot.replay_epoch : undefined;
    for (const release of releases) release(snapshot?.session_id, epoch, committed);
    if (current()) {
      if (refreshHistory) {
        void queryClient.invalidateQueries({ queryKey: historyKey, ...(historyKey.length > 1 ? { exact: true } : {}) });
      }
      void invalidateSessionListQueries(queryClient);
    }
  }
}

interface ReplayGap { sid: string; id: string; owner: string }
type ReattachTrigger = "active" | ReplayGap;
interface ReattachQueue { pending?: ReattachTrigger }
let reattachQueues = new WeakMap<JotaiStore, Map<string, ReattachQueue>>();

export function reattachActiveSessionAfterReconnect(): Promise<void> {
  return requestReattach(primaryLease(runtimeBridge), "active");
}

// Visibility and legacy reconnect hints may overlap. The canonical engine
// handles live gaps and its own per-owner retry budget inside the link.
async function requestReattach({ store, queryClient }: GatewayRuntimeLease, trigger: ReattachTrigger) {
  const bridge = runtimeBridge;
  const generation = attachmentGeneration();
  const profileGeneration = getProfileSwitchGeneration();
  const key = JSON.stringify([generation, profileGeneration, trigger]);
  let queues = reattachQueues.get(store);
  if (!queues) {
    queues = new Map();
    reattachQueues.set(store, queues);
  }
  const running = queues.get(key);
  if (running) {
    running.pending = trigger;
    return;
  }
  const queue: ReattachQueue = { pending: trigger };
  queues.set(key, queue);
  const current = () => bridge === runtimeBridge && generation === attachmentGeneration() &&
    profileGeneration === getProfileSwitchGeneration() && getGatewayClient().state === "open";
  try {
    while (queue.pending && current()) {
      queue.pending = undefined;
      const gap = trigger === "active" ? undefined : trigger;
      const sid = gap?.sid ?? store.get(gwSessionIdAtom);
      if (!sid) break;
      const id = gap?.id ?? resolvePersistentSessionId(sid) ?? sid;
      const owner = gap?.owner ?? mountedOwner(store, sid, id);
      const background = store.get(gwSessionIdAtom) !== sid;
      try {
        await resumeMountedSession(store, queryClient, id, owner, sid, background);
      } catch (error) {
        const stillOwned = background ? store.get(chatRuntimeBySessionAtom)[sid]?.ownerProfile === owner
          : store.get(gwSessionIdAtom) === sid && mountedOwner(store, sid, id) === owner;
        if (current() && stillOwned && isDefinitiveMissingSessionError(error)) {
          for (const sessionId of new Set([sid, id])) store.set(terminateSessionStreamAtom, sessionId);
        }
      }
    }
  } finally {
    queues.delete(key);
  }
}

/**
 * Ensure the application-level singleton GatewayRuntimeController is running.
 * Lives outside React component render cycles so route switches and profile
 * updates never tear down or re-arm reconnect state.
 */
export function ensureGatewayRuntime(lease?: GatewayRuntimeLease): GatewayRuntimeBridge {
  if (runtimeBridge) {
    if (lease) runtimeBridge.leases.push(lease);
    return runtimeBridge;
  }

  const client = getGatewayClient();
  const bridge: GatewayRuntimeBridge = {
    client,
    leases: lease ? [lease] : [],
    unsubscribeState: () => {}, unsubscribeAny: () => {},
    unsubscribeDisconnect: () => {}, unsubscribeVisibleResync: () => {},
    flushPendingDeltas: () => {}, dispatchEvent: () => {},
    applyEvent: () => {},
  };

  primaryLease(bridge).store.set(pausedDeliveriesAtom, client.pausedDeliveries ?? []);
  client.setActiveSessionResolver?.(({ session_id: sid, profile_id: profile }) => {
    const { store } = primaryLease(bridge);
    const mounted = store.get(mountedSessionOwnerAtom);
    if (mounted?.sessionIds.includes(sid)) return mounted.profile === profile;
    return store.get(gwSessionIdAtom) === sid && (mountedOwner(store, sid) ?? profile) === profile;
  });
  client.enableAutoReconnect();

  const deliver = (event: GatewayEvent) => {
    const { store, queryClient } = primaryLease(bridge);
    if (["message.delta", "reasoning.delta", "thinking.delta"].includes(event.type)) notePerfActivity();
    applyGatewayEventAndSync(event, store, queryClient);
  };

  const coalescer = createDeltaCoalescer(deliver);
  bridge.flushPendingDeltas = coalescer.flush;
  bridge.dispatchEvent = coalescer.dispatch;
  bridge.applyEvent = deliver;

  let needsResumeOnReopen = false;
  let isFirstConnect = true;
  const timeConnect = gatewayConnectTimer();
  // onState synchronously reports an already-open socket. The first
  // recovery must see the acquiring store and its lease.
  runtimeBridge = bridge;
  bridge.unsubscribeState = client.onState((state) => {
    timeConnect(state);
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
      syncSessionListsOnGatewayOpen(store, queryClient);
      if (isFirstConnect) {
        isFirstConnect = false;
        if (!store.get(gwSessionIdAtom)) {
          const restoredGwId = resolveGatewaySessionId(store.get(activeSessionIdAtom) ?? undefined);
          if (restoredGwId) store.set(gwSessionIdAtom, restoredGwId);
        }
        needsResumeOnReopen = Boolean(store.get(gwSessionIdAtom));
      }
      if (needsResumeOnReopen) {
        needsResumeOnReopen = false;
        const sid = store.get(gwSessionIdAtom);
        if (!sid || !client.hasWantedSession?.(sid, mountedOwner(store, sid) ?? store.get(activeProfileAtom))) {
          void reattachActiveSessionAfterReconnect();
        }
      }
    }
  });

  bridge.unsubscribeAny = client.onAny((event) => {
    if (event.type === "gateway.outbox_paused") {
      primaryLease(bridge).store.set(pausedDeliveriesAtom, client.pausedDeliveries ?? []);
      return;
    }
    if (event.type === "gateway.restored" || event.type === "gateway.recovery_failed" || event.type === "gateway.outbox_refused") {
      const { owner, result } = event.payload as { owner: SessionOwner; result: Frame };
      const { session_id: sid, profile_id: profile } = owner;
      const lease = primaryLease(bridge);
      const { store, queryClient } = lease;
      const bound = store.get(mountedSessionOwnerAtom)?.sessionIds.includes(sid)
        ? store.get(mountedSessionOwnerAtom)?.profile : store.get(chatRuntimeBySessionAtom)[sid]?.ownerProfile;
      if (bound && bound !== profile) return;
      if (event.type === "gateway.outbox_refused") {
        store.set(appendNoticeAtom, { sessionId: sid, level: "warning",
          text: "内核拒绝了上次未确认的操作。请核对会话记录和模型后重新提交。" });
        return;
      }
      const fail = () => {
        store.set(markReplyIncompleteAtom, sid);
        detachGatewaySession(sid, profile);
        void queryClient.invalidateQueries({ queryKey: ["session-messages", profile, sid] });
      };
      if (event.type === "gateway.recovery_failed") return fail();
      const generation = attachmentGeneration();
      const current = () => generation === attachmentGeneration() && runtimeBridge === bridge;
      coalescer.flush();
      void performResume(lease, sid, profile, current, sid, store.get(gwSessionIdAtom) !== sid, result)
        .catch(() => { if (current()) fail(); });
      return;
    }
    const owner = resolveGatewayEventOwner(event, primaryLease(bridge).store);
    if (event.session_id && !owner) return;
    const held = event.session_id && heldEvents.get(JSON.stringify([attachmentGeneration(), sessionOwnerKey(owner!, event.session_id)]));
    if (held) {
      if (event.type === "session.replay_gap") {
        held.replayGap = event;
      } else if (held.events.length < MAX_HELD_EVENTS) {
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
    onWake: () => { const l = primaryLease(bridge); return resyncSessionWatchOnWake(l.store, l.queryClient); },
  });

  bridge.unsubscribeDisconnect = client.on("gateway.disconnected", () => {
    coalescer.flush();
    heldEvents.clear();
    needsResumeOnReopen = true;
    const { store } = primaryLease(bridge);
    resetSessionSyncOnGatewayDisconnect(store);
    store.set(markStreamsReconnectingAtom);
  });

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
  const lease: GatewayRuntimeLease = { store, queryClient };
  const bridge = ensureGatewayRuntime(lease);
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
      teardownSessionWatchOnClose(lease.store);
      bridge.unsubscribeState();
      bridge.unsubscribeAny();
      bridge.unsubscribeDisconnect();
      bridge.unsubscribeVisibleResync();
      bridge.client.setActiveSessionResolver?.();
      bridge.client.disableAutoReconnect();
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
  resumeFlights = new WeakMap();
  reattachQueues = new WeakMap();
}
