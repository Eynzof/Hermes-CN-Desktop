import { useContext, useMemo, useSyncExternalStore } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { isAgentChatActive } from "@/components/bots/agent-roster-section";
import { agentRosterKey } from "@/hooks/use-agents";
import {
  rememberedAgentCanonicalSession,
  toAgents,
  type Agent,
  type RosterProfile,
} from "@/lib/bots/roster";
import { extractChatRouteSessionId } from "@/lib/chat-route-memory";
import { sessionStorageKey } from "@/lib/connection-scope";
import { sessionIdMatches } from "@/lib/session-activity";
import { sessionProfileOf } from "@/lib/session-profile";
import type { WorkbenchRailView } from "./workbench-chat-helpers";

export interface WorkbenchLocationState {
  railView?: WorkbenchRailView;
}

const EMPTY_ROSTER: readonly RosterProfile[] = [];
const EMPTY_AGENTS: readonly Agent[] = [];

/**
 * Passively reads cached `["agents", "roster"]` profiles without triggering extra fetches
 * and without throwing when rendered outside a `<QueryClientProvider>` (e.g. unit tests).
 */
export function usePassiveAgents(): readonly Agent[] {
  const queryClient = useContext(QueryClientContext);

  const subscribe = useMemo(() => {
    if (!queryClient) return () => () => {};
    return (listener: () => void) =>
      queryClient.getQueryCache().subscribe((event) => {
        const key = event.query.queryKey;
        if (
          key.length === agentRosterKey.length &&
          key[0] === agentRosterKey[0] &&
          key[1] === agentRosterKey[1]
        ) {
          listener();
        }
      });
  }, [queryClient]);

  const getSnapshot = useMemo(() => {
    if (!queryClient) return () => EMPTY_ROSTER;
    return () =>
      queryClient.getQueryData<RosterProfile[]>(agentRosterKey) ?? EMPTY_ROSTER;
  }, [queryClient]);

  const roster = useSyncExternalStore(subscribe, getSnapshot, () => EMPTY_ROSTER);
  return useMemo(() => (roster.length === 0 ? EMPTY_AGENTS : toAgents(roster)), [roster]);
}

export function parsePathToLocation(path: string): { pathname: string; search: string } {
  const hashStripped = path.split("#", 1)[0] || "/";
  const queryIdx = hashStripped.indexOf("?");
  if (queryIdx === -1) {
    return { pathname: hashStripped || "/", search: "" };
  }
  return {
    pathname: hashStripped.slice(0, queryIdx) || "/",
    search: hashStripped.slice(queryIdx),
  };
}

export function resolveAgentTaskOwner(
  location: { pathname: string; search: string },
  activeProfile?: string | null,
): { taskId: string; owner: string; explicitProfile: string | null } | null {
  const taskId = extractChatRouteSessionId(location.pathname);
  if (!taskId) return null;
  const explicitProfile = new URLSearchParams(location.search).get("profile")?.trim() || null;
  const owner =
    explicitProfile ||
    sessionProfileOf(taskId) ||
    activeProfile?.trim() ||
    "default";
  return { taskId, owner, explicitProfile };
}

/**
 * Returns true when `location` is viewing an Agent's persistent `/tasks/:taskId` chat:
 * - Explicitly flagged via router `location.state.railView === "agents"`, OR
 * - Matches an Agent's canonical / resolved / remembered persistent session ID.
 */
export function isAgentTaskLocation(
  location: { pathname: string; search: string; state?: unknown },
  agents: readonly Agent[],
  activeProfile?: string | null,
): boolean {
  const resolved = resolveAgentTaskOwner(location, activeProfile);
  if (!resolved) return false;
  const { taskId, owner } = resolved;

  const stateRailView = (location.state as WorkbenchLocationState | null)?.railView;
  if (stateRailView === "agents") return true;

  for (const agent of agents) {
    if (agent.name === owner && isAgentChatActive(agent, taskId)) {
      return true;
    }
  }

  const remembered = rememberedAgentCanonicalSession(owner);
  if (remembered && sessionIdMatches(remembered, taskId)) {
    return true;
  }

  return false;
}

export function isAgentRailLocation(
  location: { pathname: string; search: string; state?: unknown },
  agents: readonly Agent[],
  activeProfile?: string | null,
): boolean {
  return (
    location.pathname === "/agents" ||
    location.pathname.startsWith("/agents/") ||
    isAgentTaskLocation(location, agents, activeProfile)
  );
}

// ── Independent `智能体` rail route memory (mirrors group-route-memory.ts) ──

interface RememberedAgentEntry {
  path: string;
  profile: string;
}

const lastAgentPathByScope = new Map<string, RememberedAgentEntry>();

function normalizeProfile(profile: string | null | undefined): string {
  const trimmed = typeof profile === "string" ? profile.trim() : "";
  return trimmed || "default";
}

function agentMemoryKey(profile: string | null | undefined): string {
  return sessionStorageKey(`${normalizeProfile(profile)}:agent`);
}

export function rememberAgentPath(
  profile: string | null | undefined,
  path: string,
): void {
  const pathname = path.split(/[?#]/, 1)[0] || "/";
  if (
    pathname !== "/agents" &&
    !pathname.startsWith("/agents/") &&
    extractChatRouteSessionId(pathname) === null
  ) {
    return;
  }
  const normalized = normalizeProfile(profile);
  lastAgentPathByScope.set(agentMemoryKey(normalized), {
    path,
    profile: normalized,
  });
}

export function getRememberedAgentPath(
  profile: string | null | undefined,
): string | undefined {
  return lastAgentPathByScope.get(agentMemoryKey(profile))?.path;
}

export function agentRailDestination(
  profile: string | null | undefined,
  currentLocation: { pathname: string; search: string; state?: unknown },
  agents: readonly Agent[] = EMPTY_AGENTS,
): string {
  if (isAgentRailLocation(currentLocation, agents, profile)) {
    return `${currentLocation.pathname}${currentLocation.search}`;
  }
  return getRememberedAgentPath(profile) ?? "/agents";
}

export function resetRememberedAgentPaths(): void {
  lastAgentPathByScope.clear();
}

export function resetAllAgentNavMemoryForTests(): void {
  lastAgentPathByScope.clear();
}
