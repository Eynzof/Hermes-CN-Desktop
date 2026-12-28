import type { QueryClient } from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import type { GatewayEvent } from "@hermes/protocol";
import { subscribeAppVisibility } from "@/lib/app-visibility";
import { getGatewayClient, parseGatewayFrameParams } from "@/lib/gateway-client";
import { runtime } from "@/lib/runtime";
import { parseGatewayResult } from "@/lib/gateway-result";
import { createDeltaCoalescer } from "@/lib/gateway-delta-coalescer";
import {
  activeAdmissions,
  isDefinitiveMissingSessionError,
  reattachAfterReconnect,
} from "@/lib/gateway-reconnect";
import { queryClient as appQueryClient } from "@/lib/query-client";
import {
  attachmentGeneration, detachGatewaySession, rememberSessionMapping, resolveGatewaySessionId,
  resolvePersistentSessionId, sessionAttachment,
} from "@/lib/session-map";
import { eventReplayEpoch } from "@/lib/gateway-canonical-tracker";
import { sessionStorageKey } from "@/lib/connection-scope";
import { attachedSessionOwner, getProfileSwitchGeneration, rememberSessionProfiles, wireProfile } from "@/lib/session-profile";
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
  settleDetachedTurnAtom,
  terminateSessionStreamAtom,
} from "@/stores/chat";
import { stoppingTurnsAtom } from "@/stores/stopping-turn";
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
  if (owner && syncRouteFromGatewayEvent(event, store, owner, staleRoute) === "duplicate") return;
  store.set(applyGatewayEventAtom, event, staleRoute, owner);
  if (event.type === "session.replay_gap" && sid && owner) {
    // Capture the verified owner and alias before clearing the old binding.
    // The socket stays open when Core drops a slow consumer's subscription.
    const id = resolvePersistentSessionId(sid) ?? sid;
    const client = getGatewayClient();
    client.invalidateSessionReplay?.(sid, owner);
    detachGatewaySession(sid, owner);
    if (client.state === "open" && (store.get(gwSessionIdAtom) === sid ||
        isTurnInFlight(store.get(chatRuntimeBySessionAtom)[sid]?.streamStatus))) {
      void requestReattach({ store, queryClient }, { sid, owner, id });
    } else {
      void queryClient.invalidateQueries({ queryKey: ["session-messages", owner, id] });
    }
    return;
  }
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
): (targetSessionId?: string, resumedReplayEpoch?: string) => void {
  const generation = attachmentGeneration();
  const key = JSON.stringify([generation, ownerProfile, sessionId]);
  const buffer = heldEvents.get(key) ?? { events: [], overflowed: false, readers: 0 };
  buffer.readers++;
  heldEvents.set(key, buffer);
  let released = false;
  return (targetSessionId?: string, resumedReplayEpoch?: string) => {
    if (released) return;
    released = true;
    buffer.readers--;
    if (buffer.readers > 0 || heldEvents.get(key) !== buffer) return;
    heldEvents.delete(key);
    if (generation !== attachmentGeneration()) return;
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
  return JSON.stringify([attachmentGeneration(), getProfileSwitchGeneration(), profile, sessionStorageKey(id)]);
}

/** Join a pending resume before using its route. Otherwise, only the current
 * socket's verified owner and subscription may skip a new resume. */
export function attachedSession(store: JotaiStore, id: string, owner: string): string | undefined {
  if (resumeFlights.get(store)?.has(flightKey(id, owner))) return undefined;
  const client = getGatewayClient();
  if (client.state !== "open" || client.socketOpen === false) return undefined;
  return resolveGatewaySessionId(id, gatewayId => {
    const binding = sessionAttachment(gatewayId);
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
  background = false,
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
  const release = holdEvents(previous, owner);
  const releasePersistent = previous !== id ? holdEvents(id, owner) : undefined;
  let snapshot: SessionResumeResult | undefined;
  let committed = false;
  let refreshHistory = Boolean(reconnectFrom);
  let historyKey = client.isCanonicalGateway ? ["session-messages", owner, id] : ["session-messages"];
  const validate = () => {
    const live = store.get(mountedSessionOwnerAtom);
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
        const raw = await client.request("session.resume", {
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
        const route = extractRouteFromSessionPayload(result);
        const yolo = result.info?.yolo ?? result.yolo;
        const existing = store.get(chatRuntimeBySessionAtom)[gatewayId];
        if (existing?.ownerProfile && existing.ownerProfile !== owner) {
          store.get(stoppingTurnsAtom)[gatewayId]?.finish("finished");
          store.set(resetChatSessionAtom, gatewayId);
        }
        rememberSessionProfiles([[id, owner], [persistentId, owner], [gatewayId, owner]]);
        rememberSessionMapping(gatewayId, persistentId, owner, result);
        mirrorSessionWorkspaceMapping(gatewayId, persistentId);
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
        if (replay || (reconnectFrom && lastSeq !== undefined)) {
          applyMissedEvents(gatewayId, replay, result.last_sequence);
        }
        const running = result.running === true;
        const hasActiveTurn = running || activeAdmissions(result, owner).length > 0;
        store.set(applyGatewayEventAtom, {
          type: "session.info", session_id: gatewayId,
          payload: {
            ...(hasActiveTurn ? {
              running, turn_started_at: result.turn_started_at, pending: result.pending,
              execution_generation: result.execution_generation, authority_epoch: result.authority_epoch,
            } : {}),
            ...(typeof yolo === "boolean" ? { yolo } : {}),
            ...(route ? { model: route.route.model, provider: route.route.provider,
              ...(route.fromWireRouteView ? { route: route.route } : {}) } : {}),
          },
        }, false, owner);
        // Admit the new generation first. Otherwise the previous Stop gate
        // rejects its approval and clarification requests as late frames.
        store.set(restorePendingPromptsAtom, gatewayId, result.pending_clarify, result.pending_prompts);
        if (hasActiveTurn && (!sameOwner || existing?.interrupted || !isTurnInFlight(existing?.streamStatus))) {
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
    release(snapshot?.session_id, epoch);
    releasePersistent?.(snapshot?.session_id, epoch);
    if (current()) {
      if (refreshHistory) {
        void queryClient.invalidateQueries({ queryKey: historyKey, ...(historyKey.length > 1 ? { exact: true } : {}) });
      }
      void invalidateSessionListQueries(queryClient);
    }
  }
}

interface ReplayGap {
  sid: string;
  id: string;
  owner: string;
}

type ReattachTrigger = "active" | ReplayGap;
interface ReattachQueue { pending?: ReattachTrigger; waitingFor?: ReplayGap }
interface GapBudget { attempts: number; finishedAt: number }
let reattachQueues = new WeakMap<JotaiStore, Map<string, ReattachQueue>>();
let gapBudgets = new WeakMap<JotaiStore, Map<string, GapBudget>>();
const GAP_RETRY_DELAYS_MS = [0, 250, 500];
const GAP_QUIET_MS = 5_000;

// A gap just after the receipt belongs to the same burst as one held during
// resume. Expire idle counters on the next gap, without keeping timers alive.
function gapBudget(store: JotaiStore, gap: ReplayGap): GapBudget {
  let budgets = gapBudgets.get(store);
  if (!budgets) {
    budgets = new Map();
    gapBudgets.set(store, budgets);
  }
  const now = Date.now();
  for (const [key, entry] of budgets) {
    if (now - entry.finishedAt >= GAP_QUIET_MS) budgets.delete(key);
  }
  const key = flightKey(gap.sid, gap.owner);
  const budget = budgets.get(key) ?? { attempts: 0, finishedAt: now };
  budgets.set(key, budget);
  return budget;
}

export function reattachActiveSessionAfterReconnect(): Promise<void> {
  return requestReattach(primaryLease(runtimeBridge), "active");
}

/** Coalesce foreground wake/reconnect triggers. Background streams have
 * independent queues so a busy session cannot delay another owner. */
async function requestReattach({ store, queryClient }: GatewayRuntimeLease, trigger: ReattachTrigger) {
  const bridge = runtimeBridge;
  const generation = attachmentGeneration();
  const profileGeneration = getProfileSwitchGeneration();
  const background = trigger !== "active" && store.get(gwSessionIdAtom) !== trigger.sid;
  const key = JSON.stringify([generation, profileGeneration, background ? [trigger.owner, trigger.sid] : "active"]);
  let queues = reattachQueues.get(store);
  if (!queues) {
    queues = new Map();
    reattachQueues.set(store, queues);
  }
  const running = queues.get(key);
  if (running) {
    // During backoff the coming RPC already covers this gap.
    if (trigger !== "active" && running.waitingFor?.sid === trigger.sid &&
        running.waitingFor.owner === trigger.owner) return;
    // A visibility hint must not replace a verified gap owner's identity.
    const pending = running.pending;
    if (trigger !== "active" || !pending || pending === "active" || pending.sid !== store.get(gwSessionIdAtom)) {
      running.pending = trigger;
    }
    return;
  }

  const queue: ReattachQueue = { pending: trigger };
  queues.set(key, queue);
  const current = () => bridge === runtimeBridge && generation === attachmentGeneration() &&
    profileGeneration === getProfileSwitchGeneration() && getGatewayClient().state === "open";
  try {
    while (queue.pending && current()) {
      const next: ReattachTrigger = queue.pending;
      queue.pending = undefined;
      const gap = next === "active" ? undefined : next;
      const sid = gap?.sid ?? store.get(gwSessionIdAtom);
      if (!sid) break;
      const id = gap?.id ?? resolvePersistentSessionId(sid) ?? sid;
      const owner = gap?.owner ?? mountedOwner(store, sid, id);
      const budget = gap && gapBudget(store, gap);
      if (gap && budget) {
        queue.waitingFor = gap;
        // A buffered gap can be released inside performResume's finally.
        // Wait for that transaction to leave resumeFlights before resubscribing.
        const flight = resumeFlights.get(store)?.get(flightKey(id, gap.owner));
        if (flight) await flight.catch(() => {});
        const delay = GAP_RETRY_DELAYS_MS[budget.attempts];
        if (delay === undefined) {
          queue.waitingFor = undefined;
          // Stay detached and incomplete. A later foreground sync can retry.
          void queryClient.invalidateQueries({ queryKey: ["session-messages", gap.owner, id] });
          continue;
        }
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        queue.waitingFor = undefined;
        if (!current() || (!background && store.get(gwSessionIdAtom) !== sid) ||
            store.get(chatRuntimeBySessionAtom)[sid]?.ownerProfile !== gap.owner ||
            sessionAttachment(sid)?.owner === gap.owner) continue;
        budget.attempts++;
        budget.finishedAt = Infinity;
      }
      try {
        await resumeMountedSession(store, queryClient, id, owner, sid, background);
      } catch (error) {
        const stillOwned = background ? store.get(chatRuntimeBySessionAtom)[sid]?.ownerProfile === owner
          : store.get(gwSessionIdAtom) === sid && mountedOwner(store, sid, id) === owner;
        if (current() && stillOwned && isDefinitiveMissingSessionError(error)) {
          for (const sessionId of new Set([sid, id])) store.set(terminateSessionStreamAtom, sessionId);
        }
      } finally {
        if (budget) budget.finishedAt = Date.now();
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

  const bridge: GatewayRuntimeBridge = {
    leases: lease ? [lease] : [],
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

  // onState synchronously reports an already-open socket. The first
  // recovery must see the acquiring store and its lease.
  runtimeBridge = bridge;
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
        if (!store.get(gwSessionIdAtom)) {
          const restoredGwId = resolveGatewaySessionId(store.get(activeSessionIdAtom) ?? undefined);
          if (restoredGwId) store.set(gwSessionIdAtom, restoredGwId);
        }
        needsResumeOnReopen = Boolean(store.get(gwSessionIdAtom));
      }
      if (needsResumeOnReopen) {
        needsResumeOnReopen = false;
        void reattachActiveSessionAfterReconnect();
      }
    }
  });

  bridge.unsubscribeAny = client.onAny((event) => {
    const owner = resolveGatewayEventOwner(event, primaryLease(bridge).store);
    if (event.session_id && !owner) return;
    const held = event.session_id && heldEvents.get(JSON.stringify([attachmentGeneration(), owner, event.session_id]));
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
  });

  bridge.unsubscribeDisconnect = client.on("gateway.disconnected", () => {
    coalescer.flush();
    heldEvents.clear();
    needsResumeOnReopen = true;
    const { store } = primaryLease(bridge);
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
  resumeFlights = new WeakMap();
  reattachQueues = new WeakMap();
  gapBudgets = new WeakMap();
}
