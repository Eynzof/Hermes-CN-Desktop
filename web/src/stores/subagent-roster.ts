import { atom, getDefaultStore } from "jotai";
import {
  SubagentRosterResult,
  type SubagentRosterEntry,
} from "@hermes/protocol";
import { captureConnectionFence, isConnectionFenceValid } from "@/lib/connection-fence";
import { currentConnectionScope, parseScopedSessionKey, scopedSessionKey } from "@/lib/session-key";
import { resolvePersistentSessionId } from "@/lib/session-map";
import { explicitProfile, wireProfile } from "@/lib/session-profile";
import { sessionIdMatches } from "@/lib/session-activity";
import {
  defaultGatewayRequest,
  type GatewayRequestFn,
} from "@/stores/gateway-active-sessions";
import { subagentsForProfile, type SubagentProgress } from "@/stores/subagents";

type JotaiStore = ReturnType<typeof getDefaultStore>;

let rosterSyncEpoch = 0;
const latestRosterSeqByOwner = new Map<string, number>();

/**
 * App-wide running subagent & background-task roster fetched from `subagent.roster`,
 * strictly keyed by `(connection, profile, session_id)`.
 */
export const subagentRosterByKeyAtom = atom<Record<string, SubagentRosterEntry>>({});

export interface SessionRosterBadge {
  tone: "err" | "run";
  failedCount: number;
  runningCount: number;
  label: string;
  title: string;
}

function sameRosterEntry(
  a: SubagentRosterEntry | undefined,
  b: SubagentRosterEntry | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.session_id === b.session_id &&
    (a.subagents ?? 0) === (b.subagents ?? 0) &&
    (a.background ?? 0) === (b.background ?? 0) &&
    (a.tasks?.length ?? 0) === (b.tasks?.length ?? 0)
  );
}

export function clearSubagentRoster(store: JotaiStore = getDefaultStore()): void {
  rosterSyncEpoch += 1;
  latestRosterSeqByOwner.clear();
  const prev = store.get(subagentRosterByKeyAtom);
  if (Object.keys(prev).length > 0) {
    store.set(subagentRosterByKeyAtom, {});
  }
}

export function commitProfileSubagentRoster(
  store: JotaiStore,
  connection: string,
  profile: string,
  entries: readonly SubagentRosterEntry[],
): void {
  const prev = store.get(subagentRosterByKeyAtom);
  const next: Record<string, SubagentRosterEntry> = {};

  for (const [key, value] of Object.entries(prev)) {
    const parts = parseScopedSessionKey(key);
    if (parts && parts.connection === connection && parts.profile === profile) {
      continue;
    }
    next[key] = value;
  }

  for (const entry of entries) {
    const sid = entry.session_id?.trim();
    if (!sid) continue;
    const subagents = Math.max(0, entry.subagents ?? 0);
    const background = Math.max(0, entry.background ?? 0);
    if (subagents <= 0 && background <= 0) continue;
    const key = scopedSessionKey({ id: sid, profile, connection });
    next[key] = { ...entry, session_id: sid, subagents, background };
  }

  const prevKeys = Object.keys(prev);
  const nextKeys = Object.keys(next);
  if (
    prevKeys.length !== nextKeys.length ||
    nextKeys.some((key) => !sameRosterEntry(prev[key], next[key]))
  ) {
    store.set(subagentRosterByKeyAtom, next);
  }
}

/**
 * Poll `subagent.roster` per profile and commit active subagent counts into
 * `subagentRosterByKeyAtom`. Degrades silently when disconnected or unsupported.
 */
export async function refreshSubagentRosterForProfiles(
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

  const reqEpoch = rosterSyncEpoch;
  const reqFence = captureConnectionFence();
  const connection = reqFence.connectionScope || currentConnectionScope();

  await Promise.all(
    normalizedProfiles.map(async (profile) => {
      const ownerKey = JSON.stringify([connection, profile]);
      const reqSeq = (latestRosterSeqByOwner.get(ownerKey) ?? 0) + 1;
      latestRosterSeqByOwner.set(ownerKey, reqSeq);
      try {
        const wired = wireProfile(profile);
        const raw = await request("subagent.roster", wired ? { profile: wired } : {}, 10_000);
        if (
          rosterSyncEpoch !== reqEpoch ||
          !isConnectionFenceValid(reqFence, { checkAttachmentGen: true }) ||
          latestRosterSeqByOwner.get(ownerKey) !== reqSeq
        ) {
          return;
        }
        const parsed = SubagentRosterResult.safeParse(raw);
        if (!parsed.success) return;
        commitProfileSubagentRoster(store, connection, profile, parsed.data.sessions);
      } catch {
        // Older Core without subagent.roster or unreachable profile: degrade cleanly.
      }
    }),
  );
}

function collectLiveSessionSubagents(
  sessionId: string,
  profile: string | undefined,
  subagentsBySession: Readonly<Record<string, readonly SubagentProgress[]>> | undefined,
): SubagentProgress[] {
  if (!subagentsBySession) return [];
  const targetProfile = explicitProfile(profile);
  const seen = new Set<string>();
  const out: SubagentProgress[] = [];
  for (const [entrySessionId, items] of Object.entries(subagentsBySession)) {
    if (!items?.length) continue;
    if (
      entrySessionId === sessionId ||
      resolvePersistentSessionId(entrySessionId) === sessionId ||
      sessionIdMatches(sessionId, entrySessionId)
    ) {
      for (const item of subagentsForProfile(items, targetProfile)) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        out.push(item);
      }
    }
  }
  return out;
}

/**
 * Resolve a compact left-sidebar operational badge for a session row.
 * Prioritizes red error tone when the live store knows failed subagents for the
 * SAME profile, otherwise shows an amber running pill when `subagents > 0`.
 */
export function resolveSessionRosterBadge(params: {
  sessionId: string;
  profile?: string;
  connection?: string;
  rosterByKey?: Readonly<Record<string, SubagentRosterEntry>>;
  subagentsBySession?: Readonly<Record<string, readonly SubagentProgress[]>>;
}): SessionRosterBadge | null {
  const { sessionId, profile, connection, rosterByKey, subagentsBySession } = params;
  const scopedKey = scopedSessionKey({ id: sessionId, profile, connection });
  const rosterEntry = rosterByKey?.[scopedKey];
  const rosterSubagents = Math.max(0, rosterEntry?.subagents ?? 0);

  const liveItems = collectLiveSessionSubagents(sessionId, profile, subagentsBySession);
  let failedCount = 0;
  let liveRunning = 0;
  for (const item of liveItems) {
    if (item.status === "failed") failedCount += 1;
    else if (item.status === "running" || item.status === "queued") liveRunning += 1;
  }

  const runningCount = Math.max(liveRunning, rosterSubagents);

  if (failedCount > 0) {
    const label =
      runningCount > 0 ? `${failedCount} 异常 · ${runningCount}` : `${failedCount} 异常`;
    const title =
      runningCount > 0
        ? `子会话：${failedCount} 个异常，${runningCount} 个运行中`
        : `子会话：${failedCount} 个异常`;
    return { tone: "err", failedCount, runningCount, label, title };
  }

  if (runningCount > 0) {
    return {
      tone: "run",
      failedCount: 0,
      runningCount,
      label: `${runningCount} 运行`,
      title: `后台运行中的子会话：${runningCount} 个`,
    };
  }

  return null;
}
