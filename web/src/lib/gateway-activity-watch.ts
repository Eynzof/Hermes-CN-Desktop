import type { QueryClient } from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import {
  SessionsActivityPayload,
  SessionsWatchResult,
  type GatewayEvent,
  type SessionsActivityPayload as SessionsActivityPayloadType,
} from "@hermes/protocol";
import { captureConnectionFence, isConnectionFenceValid } from "@/lib/connection-fence";
import { currentConnectionScope } from "@/lib/session-key";
import { detachGatewaySession } from "@/lib/session-map";
import { wireProfile } from "@/lib/session-profile";
import {
  applySessionActivityItems,
  clearGatewayActiveSessions,
  defaultGatewayRequest,
  refreshActiveSessionsForProfiles,
  resolveKnownProfileNames,
  type GatewayRequestFn,
} from "@/stores/gateway-active-sessions";

type JotaiStore = ReturnType<typeof getDefaultStore>;

const MAX_BUFFERED_ACTIVITY_EVENTS = 2_048;
const GAP_RESYNC_COOLDOWN_MS = 1_500;

export type SessionsWatchSelector =
  | { profiles: "all"; profile?: undefined }
  | { profile?: string; profiles?: undefined };

/**
 * Construct strict JSON-RPC `params` for `sessions.watch`.
 * Never emits `profile: null`, `profiles: null`, or empty string keys — Core's
 * Pydantic contract rejects explicit `null` values with `4001 invalid_params`.
 */
export function buildSessionsWatchParams(
  selector?: SessionsWatchSelector,
): Record<string, unknown> {
  if (!selector) return {};
  if (selector.profiles === "all") {
    return { profiles: "all" };
  }
  const cleanProfile = typeof selector.profile === "string" ? selector.profile.trim() : "";
  if (cleanProfile) {
    return { profile: cleanProfile };
  }
  return {};
}

/** Next expected sequence number within a single `sessions.watch` subscription (1..MAX_SAFE_INTEGER wrap). */
export function nextActivitySeq(prevSeq: number): number {
  if (!Number.isSafeInteger(prevSeq) || prevSeq <= 0) return 1;
  return prevSeq >= Number.MAX_SAFE_INTEGER ? 1 : prevSeq + 1;
}

function isDuplicateOrStaleSeq(lastSeq: number, incomingSeq: number): boolean {
  if (lastSeq <= 0) return false;
  if (incomingSeq === lastSeq) return true;
  // Detect wraparound near MAX_SAFE_INTEGER (not stale).
  if (lastSeq >= Number.MAX_SAFE_INTEGER - 1024 && incomingSeq <= 1024) {
    return false;
  }
  return incomingSeq < lastSeq;
}

function extractRpcCodeAndReason(error: unknown): { code?: number; reason?: string; message: string } {
  const err = error as { code?: unknown; data?: { reason?: unknown }; message?: unknown } | null;
  const message =
    typeof err?.message === "string"
      ? err.message
      : error instanceof Error
        ? error.message
        : String(error ?? "");
  const code = typeof err?.code === "number" ? err.code : undefined;
  const reason = typeof err?.data?.reason === "string" ? err.data.reason : undefined;
  return { code, reason, message };
}

function isPermissionDeniedError(error: unknown): boolean {
  const { code, reason, message } = extractRpcCodeAndReason(error);
  return (
    reason === "permission_denied" ||
    (code === 4001 && /permission_denied/i.test(message))
  );
}

function isUnsupportedWatchError(error: unknown): boolean {
  const { code, reason, message } = extractRpcCodeAndReason(error);
  return (
    code === -32601 ||
    code === 4001 ||
    reason === "invalid_params" ||
    reason === "permission_denied" ||
    /method not found|unknown method|-32601/i.test(message)
  );
}

type WatchLifecycle = "idle" | "subscribing" | "hydrating" | "active" | "unsupported";

interface ActivityWatchControllerState {
  generation: number;
  lifecycle: WatchLifecycle;
  scope: "all" | "single";
  connection: string;
  lastSeq: number;
  buffered: SessionsActivityPayloadType[];
  overflowed: boolean;
  resyncInFlight: boolean;
  lastGapResyncAt: number;
  hydratedProfiles: Set<string>;
}

const watchState: ActivityWatchControllerState = {
  generation: 0,
  lifecycle: "idle",
  scope: "all",
  connection: "",
  lastSeq: 0,
  buffered: [],
  overflowed: false,
  resyncInFlight: false,
  lastGapResyncAt: 0,
  hydratedProfiles: new Set(),
};

export interface ActivityWatchOptions {
  requestFn?: GatewayRequestFn;
  profiles?: readonly string[];
  preferredScope?: "all" | "single";
}

function invalidateSessionCachesForActivity(
  queryClient: QueryClient,
  payload: SessionsActivityPayloadType,
): void {
  const hasTerminalOrDetach = payload.items.some(
    (item) => item.state === "idle" || item.state === "detached",
  );
  if (!hasTerminalOrDetach) return;
  void queryClient.invalidateQueries({ queryKey: ["sessions", payload.profile] });
  for (const item of payload.items) {
    if (item.state === "detached" && item.target_session_id?.trim()) {
      void queryClient.invalidateQueries({
        queryKey: ["session", payload.profile, item.target_session_id.trim()],
        exact: true,
      });
    }
  }
}

function applyPayloadAndCheckGap(
  payload: SessionsActivityPayloadType,
  store: JotaiStore,
  queryClient?: QueryClient,
): { gapDetected: boolean } {
  const expected = nextActivitySeq(watchState.lastSeq);
  if (payload.seq === expected) {
    watchState.lastSeq = payload.seq;
    applySessionActivityItems(store, watchState.connection, payload.profile, payload.items);
    if (queryClient) invalidateSessionCachesForActivity(queryClient, payload);
    return { gapDetected: false };
  }
  if (isDuplicateOrStaleSeq(watchState.lastSeq, payload.seq)) {
    return { gapDetected: false };
  }
  // Sequence jumped: still apply transition best-effort and schedule a full baseline resync.
  watchState.lastSeq = payload.seq;
  applySessionActivityItems(store, watchState.connection, payload.profile, payload.items);
  if (queryClient) invalidateSessionCachesForActivity(queryClient, payload);
  return { gapDetected: true };
}

async function resyncBaselineAfterGap(
  store: JotaiStore,
  queryClient: QueryClient,
  gen: number,
  options?: ActivityWatchOptions,
): Promise<void> {
  if (watchState.generation !== gen || watchState.lifecycle !== "active") return;
  const now = Date.now();
  if (watchState.resyncInFlight || now - watchState.lastGapResyncAt < GAP_RESYNC_COOLDOWN_MS) {
    return;
  }
  watchState.resyncInFlight = true;
  watchState.lastGapResyncAt = now;
  const preferredScope = watchState.scope;
  try {
    await startActivityWatch(store, queryClient, {
      ...options,
      preferredScope,
    });
  } finally {
    watchState.resyncInFlight = false;
  }
}

/**
 * Subscribe to real-time `sessions.activity` via `sessions.watch`, discard any
 * stale in-flight frames from a prior watch before the new ACK arrives (including
 * within a single `TauriLinkSocket` multi-frame poll batch), establish per-profile
 * baselines with `session.active_list`, and drain post-ACK buffered transitions in
 * strict sequence order.
 *
 * Silently falls back to `sessions.watch({})` for single-profile credentials and
 * degrades cleanly to `session.active_list` polling on older Core (`cn.16`).
 */
export async function startActivityWatch(
  store: JotaiStore,
  queryClient: QueryClient,
  options?: ActivityWatchOptions,
): Promise<void> {
  const request = options?.requestFn ?? defaultGatewayRequest();
  if (!request) return;

  const reqFence = captureConnectionFence();
  const gen = ++watchState.generation;
  const connection = reqFence.connectionScope || currentConnectionScope();
  const profiles = options?.profiles ?? resolveKnownProfileNames(queryClient, store);
  const initialScope: "all" | "single" = options?.preferredScope ?? "all";

  // Enter "subscribing" BEFORE sending sessions.watch so in-flight frames from any
  // previous subscription on the same socket cannot enter `buffered` or poison `lastSeq`.
  watchState.lifecycle = "subscribing";
  watchState.scope = initialScope;
  watchState.connection = connection;
  watchState.lastSeq = 0;
  watchState.buffered = [];
  watchState.overflowed = false;
  watchState.hydratedProfiles = new Set();

  const isStillCurrent = () =>
    watchState.generation === gen &&
    isConnectionFenceValid(reqFence, { checkAttachmentGen: true });

  const adoptWatchAck = (raw: unknown, scope: "all" | "single"): { watching: boolean; seq?: number | null } | null => {
    const parsed = SessionsWatchResult.safeParse(raw);
    if (!parsed.success || !parsed.data.watching) return null;
    if (watchState.lifecycle === "subscribing") {
      watchState.scope = scope;
      watchState.lifecycle = "hydrating";
      watchState.lastSeq =
        typeof parsed.data.seq === "number" && parsed.data.seq >= 0 ? parsed.data.seq : 0;
    }
    return parsed.data;
  };

  const sendWatch = (selector: SessionsWatchSelector, scope: "all" | "single") =>
    request("sessions.watch", buildSessionsWatchParams(selector), {
      timeoutMs: 10_000,
      dispatch: {
        beforeSend: () => {},
        onDispatched: () => {},
        // Synchronous wire boundary: flips "subscribing" -> "hydrating" right between
        // the sessions.watch reply frame and any subsequent seq=1 frame in the same poll batch.
        onReply: (raw) => {
          if (!isStillCurrent()) return;
          adoptWatchAck(raw, scope);
        },
      },
    });

  let watchResult: { watching: boolean; seq?: number | null } | null = null;
  if (initialScope === "all") {
    try {
      const raw = await sendWatch({ profiles: "all" }, "all");
      if (!isStillCurrent()) return;
      watchResult = adoptWatchAck(raw, "all");
    } catch (error) {
      if (!isStillCurrent()) return;
      if (isPermissionDeniedError(error)) {
        // Single-profile token (non-host scope): retry with implicit active profile `{}`.
        watchState.lifecycle = "subscribing";
        watchState.buffered = [];
        watchState.overflowed = false;
        try {
          const rawSingle = await sendWatch({}, "single");
          if (!isStillCurrent()) return;
          watchResult = adoptWatchAck(rawSingle, "single");
        } catch (singleError) {
          if (!isStillCurrent()) return;
          if (!isUnsupportedWatchError(singleError)) {
            watchState.lifecycle = "idle";
            return;
          }
        }
      } else if (!isUnsupportedWatchError(error)) {
        watchState.lifecycle = "idle";
        return;
      }
    }
  } else {
    try {
      const rawSingle = await sendWatch({}, "single");
      if (!isStillCurrent()) return;
      watchResult = adoptWatchAck(rawSingle, "single");
    } catch (singleError) {
      if (!isStillCurrent()) return;
      if (!isUnsupportedWatchError(singleError)) {
        watchState.lifecycle = "idle";
        return;
      }
    }
  }

  if (!isStillCurrent()) return;

  if (!watchResult) {
    // Old Core (cn.16) without sessions.watch or unsupported scope: degrade cleanly.
    watchState.lifecycle = "unsupported";
    watchState.buffered = [];
    await refreshActiveSessionsForProfiles(store, profiles, request);
    return;
  }

  // Establish per-profile baseline while buffering any concurrent post-ACK sessions.activity frames.
  await refreshActiveSessionsForProfiles(store, profiles, request);
  if (!isStillCurrent()) return;

  for (const profile of profiles) watchState.hydratedProfiles.add(profile);
  watchState.lifecycle = "active";
  const pending = watchState.buffered.splice(0);
  const hadOverflow = watchState.overflowed;
  watchState.overflowed = false;

  let gapDetected = hadOverflow;
  for (const payload of pending) {
    const res = applyPayloadAndCheckGap(payload, store, queryClient);
    if (res.gapDetected) gapDetected = true;
  }

  if (gapDetected) {
    void resyncBaselineAfterGap(store, queryClient, gen, options);
  }
}

/**
 * Consume an inbound `sessions.activity` gateway event (no top-level `session_id`).
 * Discards stale pre-ACK frames while subscribing, buffers post-ACK frames during
 * baseline hydration, applies transitions in order, and triggers clean re-subscription
 * when a sequence gap is observed.
 */
export function handleSessionsActivityEvent(
  event: GatewayEvent,
  store: JotaiStore,
  queryClient: QueryClient,
  options?: ActivityWatchOptions,
): boolean {
  if (event.type !== "sessions.activity") return false;
  if (
    watchState.lifecycle === "idle" ||
    watchState.lifecycle === "subscribing" ||
    watchState.lifecycle === "unsupported"
  ) {
    return false;
  }
  const parsed = SessionsActivityPayload.safeParse(event.payload);
  if (!parsed.success) return false;

  if (watchState.lifecycle === "hydrating") {
    if (watchState.buffered.length < MAX_BUFFERED_ACTIVITY_EVENTS) {
      watchState.buffered.push(parsed.data);
    } else {
      watchState.overflowed = true;
    }
    return true;
  }

  const gen = watchState.generation;
  const { gapDetected } = applyPayloadAndCheckGap(parsed.data, store, queryClient);
  if (gapDetected) {
    void resyncBaselineAfterGap(store, queryClient, gen, options);
  }
  return true;
}

/**
 * Cleanly terminate the current `sessions.watch` subscription (on disconnect,
 * backend switch, or runtime teardown).
 */
export async function stopActivityWatch(
  store: JotaiStore,
  options?: { sendUnwatch?: boolean; clearStore?: boolean; requestFn?: GatewayRequestFn },
): Promise<void> {
  const wasSubscribed =
    watchState.lifecycle === "active" ||
    watchState.lifecycle === "hydrating" ||
    watchState.lifecycle === "subscribing";
  watchState.generation += 1;
  watchState.lifecycle = "idle";
  watchState.lastSeq = 0;
  watchState.buffered = [];
  watchState.overflowed = false;
  watchState.resyncInFlight = false;
  watchState.hydratedProfiles.clear();

  if (options?.clearStore !== false) {
    clearGatewayActiveSessions(store);
  }

  if (options?.sendUnwatch && wasSubscribed) {
    const request = options.requestFn ?? defaultGatewayRequest();
    if (request) {
      try {
        await request("sessions.unwatch", {}, 3_000);
      } catch {
        // Best-effort cleanup on close/switch.
      }
    }
  }
}

export function ensureActivityWatchIfConnected(
  store: JotaiStore,
  queryClient: QueryClient,
  options?: ActivityWatchOptions,
): void {
  const request = options?.requestFn ?? defaultGatewayRequest();
  if (!request) return;
  const profiles = options?.profiles ?? resolveKnownProfileNames(queryClient, store);
  if (watchState.lifecycle === "idle" || (watchState.lifecycle === "active" && watchState.scope === "single")) {
    void startActivityWatch(store, queryClient, options);
    return;
  }
  if (watchState.lifecycle === "active" && watchState.scope === "all") {
    const missing = profiles.filter((p) => !watchState.hydratedProfiles.has(p));
    if (missing.length > 0) {
      for (const p of missing) watchState.hydratedProfiles.add(p);
      void refreshActiveSessionsForProfiles(store, missing, request);
    }
    return;
  }
  if (watchState.lifecycle === "unsupported") {
    void refreshActiveSessionsForProfiles(store, profiles, request);
  }
}

/**
 * Best-effort plain `session.detach` (no `end_reason`) when leaving a `live_im`
 * detail page, so Core's `desktop_viewing(live)` turns false and future background
 * IM messages properly mark the session unread.
 */
export function detachLiveImObserverSession(
  sessionId: string,
  ownerProfile: string,
  requestFn?: GatewayRequestFn,
): void {
  const targetId = sessionId.trim();
  if (!targetId) return;
  const request = requestFn ?? defaultGatewayRequest();
  if (request) {
    const wired = wireProfile(ownerProfile);
    void request(
      "session.detach",
      {
        session_id: targetId,
        ...(wired ? { profile: wired } : {}),
      },
      3_000,
    ).catch(() => {});
  }
  detachGatewaySession(targetId, ownerProfile);
}

export function resetActivityWatchStateForTests(store: JotaiStore = getDefaultStore()): void {
  watchState.generation += 1;
  watchState.lifecycle = "idle";
  watchState.scope = "all";
  watchState.connection = "";
  watchState.lastSeq = 0;
  watchState.buffered = [];
  watchState.overflowed = false;
  watchState.resyncInFlight = false;
  watchState.lastGapResyncAt = 0;
  watchState.hydratedProfiles.clear();
  clearGatewayActiveSessions(store);
}
