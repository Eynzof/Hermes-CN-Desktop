import type { QueryClient } from "@tanstack/react-query";
import { atom, getDefaultStore } from "jotai";
import { SessionActiveListResult, type ProfileSummary } from "@hermes/protocol";
import { captureConnectionFence, isConnectionFenceValid } from "@/lib/connection-fence";
import { getGatewayClient } from "@/lib/gateway-client";
import { currentConnectionScope, parseScopedSessionKey, scopedSessionKey } from "@/lib/session-key";
import { explicitProfile, wireProfile } from "@/lib/session-profile";
import { activeProfileAtom } from "@/stores/ui";

type JotaiStore = ReturnType<typeof getDefaultStore>;

export type GatewayRemoteSessionStatus = "working" | "waiting" | "starting";

const LIVE_STATUSES = new Set<string>(["working", "waiting", "starting"]);

let activeSyncEpoch = 0;
const latestSeqByOwner = new Map<string, number>();

/**
 * Live remote/IM session activity map fetched from `session.active_list`,
 * strictly keyed by P0-6 `(connection, profile, session_id)` composite key.
 */
export const gatewayActiveSessionsAtom = atom<Record<string, GatewayRemoteSessionStatus>>({});

type GatewayRequestFn = <T = unknown>(
  method: string,
  params?: Record<string, unknown>,
  options?: number | { timeoutMs?: number },
) => Promise<T>;

function defaultGatewayRequest(): GatewayRequestFn | null {
  try {
    const client = getGatewayClient();
    if (client.state !== "open" || client.socketOpen === false) return null;
    return (method, params, options) => client.request(method, params, options);
  } catch {
    return null;
  }
}

export function clearGatewayActiveSessions(store: JotaiStore = getDefaultStore()): void {
  // Always bump epoch and drop sequence counters so any in-flight active_list
  // response from before a disconnect/switch is discarded even if the map was empty.
  activeSyncEpoch += 1;
  latestSeqByOwner.clear();
  const prev = store.get(gatewayActiveSessionsAtom);
  if (Object.keys(prev).length === 0) return;
  store.set(gatewayActiveSessionsAtom, {});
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
    prevKeys.length === nextKeys.length &&
    nextKeys.every((key) => prev[key] === next[key])
  ) {
    return;
  }
  store.set(gatewayActiveSessionsAtom, next);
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
        for (const item of parsed.data.sessions) {
          if (!LIVE_STATUSES.has(item.status)) continue;
          const status = item.status as GatewayRemoteSessionStatus;
          const ids = new Set<string>();
          if (item.id?.trim()) ids.add(item.id.trim());
          if (item.session_key?.trim()) ids.add(item.session_key.trim());
          for (const sid of ids) {
            freshEntries.set(scopedSessionKey({ id: sid, profile, connection }), status);
          }
        }
        commitProfileActiveSessions(store, connection, profile, freshEntries);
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
