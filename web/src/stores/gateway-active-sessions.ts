import type { QueryClient } from "@tanstack/react-query";
import { atom, getDefaultStore } from "jotai";
import {
  SessionActiveListResult,
  type ProfileSummary,
  type SessionSurfaceMode,
  type SessionsActivityItem,
} from "@hermes/protocol";
import { captureConnectionFence, isConnectionFenceValid } from "@/lib/connection-fence";
import { getGatewayClient, type GatewayRequestOptions } from "@/lib/gateway-client";
import { currentConnectionScope, parseScopedSessionKey, scopedSessionKey } from "@/lib/session-key";
import { resolvePersistentSessionId } from "@/lib/session-map";
import { explicitProfile, wireProfile } from "@/lib/session-profile";
import { chatRuntimeBySessionAtom } from "@/stores/chat";
import { activeProfileAtom } from "@/stores/ui";

type JotaiStore = ReturnType<typeof getDefaultStore>;

export type GatewayRemoteSessionStatus =
  | "working"
  | "waiting"
  | "starting"
  | "running"
  | "needs_human";

let activeSyncEpoch = 0;
const latestSeqByOwner = new Map<string, number>();

/**
 * Live remote/IM session activity map fetched from `session.active_list` and
 * updated in real time by `sessions.activity`, strictly keyed by P0-6
 * `(connection, profile, session_id)` composite key.
 */
export const gatewayActiveSessionsAtom = atom<Record<string, GatewayRemoteSessionStatus>>({});

/**
 * Authoritative `session_surface_mode` pushed by `session.active_list` /
 * `sessions.activity` (e.g. `detached` transitions), keyed by `(connection, profile, session_id)`.
 */
export const gatewaySessionSurfaceModeAtom = atom<Record<string, SessionSurfaceMode>>({});

export type GatewayRequestFn = <T = unknown>(
  method: string,
  params?: Record<string, unknown>,
  options?: number | GatewayRequestOptions,
) => Promise<T>;

export function defaultGatewayRequest(): GatewayRequestFn | null {
  try {
    const client = getGatewayClient();
    if (client.state !== "open" || client.socketOpen === false) return null;
    return (method, params, options) => client.request(method, params, options);
  } catch {
    return null;
  }
}

export function normalizeActiveListStatus(status: string): GatewayRemoteSessionStatus | null {
  if (status === "starting") return "starting";
  if (status === "working" || status === "streaming" || status === "resuming") return "working";
  if (status === "waiting") return "waiting";
  return null;
}

export function clearGatewayActiveSessions(store: JotaiStore = getDefaultStore()): void {
  // Always bump epoch and drop sequence counters so any in-flight active_list
  // response from before a disconnect/switch is discarded even if the map was empty.
  activeSyncEpoch += 1;
  latestSeqByOwner.clear();
  const prev = store.get(gatewayActiveSessionsAtom);
  if (Object.keys(prev).length > 0) {
    store.set(gatewayActiveSessionsAtom, {});
  }
  const prevSurface = store.get(gatewaySessionSurfaceModeAtom);
  if (Object.keys(prevSurface).length > 0) {
    store.set(gatewaySessionSurfaceModeAtom, {});
  }
}

export function resolveKnownProfileNames(
  queryClient: QueryClient,
  store: JotaiStore = getDefaultStore(),
): string[] {
  const active = explicitProfile(store.get(activeProfileAtom));
  const names = new Set<string>([active]);
  const cached = queryClient.getQueryData<ProfileSummary[]>(["profiles"]);
  if (Array.isArray(cached)) {
    for (const profile of cached) {
      const name = profile?.name?.trim();
      if (name) names.add(name);
    }
  }
  return Array.from(names);
}

function commitProfileActiveSessions(
  store: JotaiStore,
  connection: string,
  profile: string,
  freshEntries: Map<string, GatewayRemoteSessionStatus>,
  freshSurfaceModes: Map<string, SessionSurfaceMode>,
): void {
  const prev = store.get(gatewayActiveSessionsAtom);
  const next: Record<string, GatewayRemoteSessionStatus> = {};
  for (const [key, value] of Object.entries(prev)) {
    const parts = parseScopedSessionKey(key);
    if (parts && parts.connection === connection && parts.profile === profile) {
      continue;
    }
    next[key] = value;
  }
  for (const [key, value] of freshEntries.entries()) {
    next[key] = value;
  }

  const prevKeys = Object.keys(prev);
  const nextKeys = Object.keys(next);
  if (
    prevKeys.length !== nextKeys.length ||
    nextKeys.some((key) => prev[key] !== next[key])
  ) {
    store.set(gatewayActiveSessionsAtom, next);
  }

  if (freshSurfaceModes.size > 0) {
    const prevModes = store.get(gatewaySessionSurfaceModeAtom);
    let modesChanged = false;
    const nextModes: Record<string, SessionSurfaceMode> = { ...prevModes };
    for (const [key, mode] of freshSurfaceModes.entries()) {
      if (nextModes[key] !== mode) {
        nextModes[key] = mode;
        modesChanged = true;
      }
    }
    if (modesChanged) {
      store.set(gatewaySessionSurfaceModeAtom, nextModes);
    }
  }
}

/**
 * Apply real-time `sessions.activity` transition items to the composite-keyed
 * activity and surface-mode stores.
 */
export function applySessionActivityItems(
  store: JotaiStore,
  connection: string,
  rawProfile: string,
  items: readonly SessionsActivityItem[],
): void {
  if (items.length === 0) return;
  const profile = explicitProfile(rawProfile);

  const prevActive = store.get(gatewayActiveSessionsAtom);
  let nextActive: Record<string, GatewayRemoteSessionStatus> | null = null;

  const prevModes = store.get(gatewaySessionSurfaceModeAtom);
  let nextModes: Record<string, SessionSurfaceMode> | null = null;

  const detachedSessionIds: string[] = [];

  for (const item of items) {
    const sid = item.target_session_id?.trim();
    if (!sid) continue;
    const key = scopedSessionKey({ id: sid, profile, connection });

    if (item.state === "running" || item.state === "needs_human") {
      const current = nextActive ?? prevActive;
      if (current[key] !== item.state) {
        nextActive ??= { ...prevActive };
        nextActive[key] = item.state;
      }
    } else if (item.state === "idle") {
      const current = nextActive ?? prevActive;
      if (key in current) {
        nextActive ??= { ...prevActive };
        delete nextActive[key];
      }
      const currentModes = nextModes ?? prevModes;
      if (currentModes[key] === "detached") {
        nextModes ??= { ...prevModes };
        delete nextModes[key];
      }
    } else if (item.state === "detached") {
      const current = nextActive ?? prevActive;
      if (key in current) {
        nextActive ??= { ...prevActive };
        delete nextActive[key];
      }
      const currentModes = nextModes ?? prevModes;
      if (currentModes[key] !== "detached") {
        nextModes ??= { ...prevModes };
        nextModes[key] = "detached";
      }
      detachedSessionIds.push(sid);
    }
  }

  if (nextActive) {
    store.set(gatewayActiveSessionsAtom, nextActive);
  }
  if (nextModes) {
    store.set(gatewaySessionSurfaceModeAtom, nextModes);
  }
  if (detachedSessionIds.length > 0) {
    const detachedSet = new Set(detachedSessionIds);
    const runtimes = store.get(chatRuntimeBySessionAtom);
    let updatedRuntimes: typeof runtimes | null = null;
    for (const [rtId, rt] of Object.entries(runtimes)) {
      const persistent = resolvePersistentSessionId(rtId);
      if (!detachedSet.has(rtId) && (!persistent || !detachedSet.has(persistent))) continue;
      if (explicitProfile(rt.ownerProfile) !== profile) continue;
      if (rt.sessionSurfaceMode === "detached") continue;
      updatedRuntimes ??= { ...runtimes };
      updatedRuntimes[rtId] = {
        ...rt,
        sessionSurfaceMode: "detached",
        updatedAt: Date.now(),
      };
    }
    if (updatedRuntimes) {
      store.set(chatRuntimeBySessionAtom, updatedRuntimes);
    }
  }
}

/**
 * Query `session.active_list` per profile and align live running / waiting-for-human
 * status dots in `gatewayActiveSessionsAtom`. Degrades silently on older kernels that
 * return `-32601` or reject `profile`.
 *
 * Uses per-owner monotonic request sequence + disconnect epoch + connection fence so
 * out-of-order stale responses and late responses arriving after disconnect are ignored.
 */
export async function refreshActiveSessionsForProfiles(
  store: JotaiStore,
  profiles: readonly string[],
  requestFn?: GatewayRequestFn,
): Promise<void> {
  const request = requestFn ?? defaultGatewayRequest();
  if (!request) return;

  const normalizedProfiles = Array.from(
    new Set(profiles.map((p) => explicitProfile(p)).filter(Boolean)),
  );
  if (normalizedProfiles.length === 0) return;

  const reqEpoch = activeSyncEpoch;
  const reqFence = captureConnectionFence();
  const connection = reqFence.connectionScope || currentConnectionScope();

  await Promise.all(
    normalizedProfiles.map(async (profile) => {
      const ownerKey = JSON.stringify([connection, profile]);
      const reqSeq = (latestSeqByOwner.get(ownerKey) ?? 0) + 1;
      latestSeqByOwner.set(ownerKey, reqSeq);
      try {
        const wired = wireProfile(profile);
        const raw = await request("session.active_list", wired ? { profile: wired } : {}, 10_000);
        if (
          activeSyncEpoch !== reqEpoch ||
          !isConnectionFenceValid(reqFence, { checkAttachmentGen: true }) ||
          latestSeqByOwner.get(ownerKey) !== reqSeq
        ) {
          return;
        }
        const parsed = SessionActiveListResult.safeParse(raw);
        if (!parsed.success) return;
        const freshEntries = new Map<string, GatewayRemoteSessionStatus>();
        const freshSurfaceModes = new Map<string, SessionSurfaceMode>();
        for (const item of parsed.data.sessions) {
          const ids = new Set<string>();
          if (item.id?.trim()) ids.add(item.id.trim());
          if (item.session_key?.trim()) ids.add(item.session_key.trim());
          const status = normalizeActiveListStatus(item.status);
          for (const sid of ids) {
            const key = scopedSessionKey({ id: sid, profile, connection });
            if (status) {
              freshEntries.set(key, status);
            }
            if (item.session_surface_mode) {
              freshSurfaceModes.set(key, item.session_surface_mode);
            }
          }
        }
        commitProfileActiveSessions(store, connection, profile, freshEntries, freshSurfaceModes);
      } catch {
        // Older Core without session.active_list or unreachable profile: degrade cleanly.
      }
    }),
  );
}

/**
 * Trigger a per-profile `session.active_list` alignment when the gateway socket
 * is already open (e.g. sidebar mounts after initial WS handshake). No-op when
 * disconnected or in isolated unit tests without an active WS connection.
 */
export function syncActiveSessionsIfConnected(
  store: JotaiStore,
  queryClient: QueryClient,
): void {
  if (!defaultGatewayRequest()) return;
  void refreshActiveSessionsForProfiles(store, resolveKnownProfileNames(queryClient, store));
}
