import type { SessionSummary } from "@hermes/protocol";
import {
  resolveAgentLiveStatus,
  isAgentChatActive,
} from "@/components/bots/agent-roster-section";
import {
  BOT_CHAT_TITLE,
  rememberedAgentCanonicalSession,
  type Agent,
} from "@/lib/bots/roster";
import { sessionProfileOf } from "@/lib/session-profile";
import { isSessionPinned, resolveSessionTitleOverride } from "@/lib/session-ui-state";
import {
  isSessionActiveStatus,
  mergeLiveRuntimeSummaries,
  sessionIdMatches,
  type ChatSessionSummaryMap,
  type SessionVisualState,
  type SessionVisualStatusInput,
} from "@/lib/session-activity";

export interface MergedWorkbenchSessionsResult {
  sessions: SessionSummary[];
  botAgentBySessionId: ReadonlyMap<string, Agent>;
  botVisualStateBySessionId: ReadonlyMap<string, SessionVisualState>;
}

/**
 * Find the owning Agent if a session row is a Bot canonical chat.
 * Matches by canonical id / resolvedId / remembered id, or by `"Bot Chat"` title under an Agent profile.
 */
export function matchBotCanonicalAgent(
  session: SessionSummary,
  agents: readonly Agent[],
  fallbackProfile: string,
): Agent | undefined {
  const owner = session.profile ?? sessionProfileOf(session.id) ?? fallbackProfile;
  for (const agent of agents) {
    if (isAgentChatActive(agent, session.id)) {
      return agent;
    }
    if (session.title === BOT_CHAT_TITLE && agent.name === owner) {
      return agent;
    }
  }
  return undefined;
}

function preferredBotSessionId(agent: Agent, fallbackId?: string): string | null {
  return (
    agent.canonical?.resolvedId ||
    agent.canonical?.id ||
    rememberedAgentCanonicalSession(agent.name) ||
    fallbackId ||
    null
  );
}

/**
 * Merge regular multi-profile sessions, live runtime synthetic rows, and active/recent
 * Bot canonical chats into one consistent list for the「对话」sidebar.
 *
 * Eliminates both:
 * - Ghost rows (a streaming Bot chat synthesized with `title: null` that vanishes on completion)
 * - Duplicate rows (both a runtime synthetic row and a canonical roster row for the same Bot)
 */
export function mergeWorkbenchBotSessions(params: {
  rawSessions: readonly SessionSummary[];
  titleOverrides: Readonly<Record<string, string>>;
  agents: readonly Agent[];
  activeProfile: string;
  activeSessionId: string | null;
  pinnedSessionIds: ReadonlySet<string>;
  includeArchived: boolean;
  summaryBySession: ChatSessionSummaryMap;
  visualInput: SessionVisualStatusInput;
}): MergedWorkbenchSessionsResult {
  const {
    rawSessions,
    titleOverrides,
    agents,
    activeProfile,
    activeSessionId,
    pinnedSessionIds,
    includeArchived,
    summaryBySession,
    visualInput,
  } = params;

  const baseMerged = mergeLiveRuntimeSummaries(
    rawSessions.map((sess) => {
      const owner = sess.profile ?? sessionProfileOf(sess.id) ?? activeProfile;
      const override = resolveSessionTitleOverride(titleOverrides, sess.id, owner);
      return override ? { ...sess, title: override } : sess;
    }),
    summaryBySession,
  );

  const botAgentBySessionId = new Map<string, Agent>();
  const botVisualStateBySessionId = new Map<string, SessionVisualState>();
  const seenAgentNames = new Set<string>();
  const out: SessionSummary[] = [];

  for (const sess of baseMerged) {
    const matchedAgent = matchBotCanonicalAgent(sess, agents, activeProfile);
    if (!matchedAgent) {
      out.push(sess);
      continue;
    }

    // Deduplicate if multiple runtime/backend rows resolve to the same Bot canonical chat.
    if (seenAgentNames.has(matchedAgent.name)) {
      continue;
    }

    const liveStatus = resolveAgentLiveStatus(matchedAgent, visualInput);
    const isLive = isSessionActiveStatus(liveStatus.visualState.status);
    const canonicalId = preferredBotSessionId(matchedAgent, sess.id) ?? sess.id;
    const isOpen = isAgentChatActive(matchedAgent, activeSessionId);
    const isPinned =
      isSessionPinned(canonicalId, matchedAgent.name, pinnedSessionIds) ||
      isSessionPinned(sess.id, matchedAgent.name, pinnedSessionIds);

    // Respect hidden bots unless actively running, currently open, or pinned.
    if (matchedAgent.hidden && !isLive && !isOpen && !isPinned) {
      seenAgentNames.add(matchedAgent.name);
      continue;
    }

    seenAgentNames.add(matchedAgent.name);
    const normalized: SessionSummary = {
      ...sess,
      id: canonicalId,
      profile: matchedAgent.name,
      title: matchedAgent.label,
      model: sess.model || liveStatus.runtimeSummary?.model || matchedAgent.model || "",
      preview:
        sess.preview ||
        liveStatus.runtimeSummary?.preview ||
        matchedAgent.canonical?.preview ||
        undefined,
      last_active:
        Math.max(
          sess.last_active ?? 0,
          matchedAgent.canonical?.lastActive ?? 0,
          liveStatus.runtimeSummary?.startedAt ?? 0,
        ) || sess.started_at,
      is_active: isLive || sess.is_active === true,
    };
    out.push(normalized);
    botAgentBySessionId.set(normalized.id, matchedAgent);
    botVisualStateBySessionId.set(normalized.id, liveStatus.visualState);
  }

  // Append active, pinned, open, or previously chatted Bot canonical sessions from the roster
  // (backend omits them from normal /api/sessions because canonical chats are stored with hidden: true).
  if (!includeArchived) {
    for (const agent of agents) {
      if (seenAgentNames.has(agent.name)) continue;

      const sessionId = preferredBotSessionId(agent);
      if (!sessionId) continue;

      const liveStatus = resolveAgentLiveStatus(agent, visualInput);
      const isLive = isSessionActiveStatus(liveStatus.visualState.status);
      const isOpen = isAgentChatActive(agent, activeSessionId);
      const isPinned =
        pinnedSessionIds.has(sessionId) ||
        (agent.canonical?.id ? pinnedSessionIds.has(agent.canonical.id) : false);
      const hasHistory = Boolean(
        (agent.canonical?.lastActive && agent.canonical.lastActive > 0) ||
          agent.canonical?.preview ||
          rememberedAgentCanonicalSession(agent.name),
      );

      // Hidden bots only surface when live, currently open, or pinned.
      if (agent.hidden && !isLive && !isOpen && !isPinned) {
        continue;
      }
      // Unchatted bots stay quietly in the /agents directory until opened or active.
      if (!hasHistory && !isLive && !isOpen && !isPinned) {
        continue;
      }

      // Guard against duplicate session id already present in out.
      if (out.some((existing) => sessionIdMatches(existing.id, sessionId))) {
        continue;
      }

      const lastActive =
        Math.max(
          agent.canonical?.lastActive ?? 0,
          liveStatus.runtimeSummary?.startedAt ?? 0,
        ) || Math.floor(Date.now() / 1000);

      const synthetic: SessionSummary = {
        id: sessionId,
        source: "gateway",
        user_id: null,
        model: liveStatus.runtimeSummary?.model || agent.model || "",
        title: agent.label,
        preview:
          liveStatus.runtimeSummary?.preview ||
          agent.canonical?.preview ||
          undefined,
        started_at: lastActive,
        ended_at: isLive ? null : agent.canonical?.lastActive || null,
        end_reason: null,
        last_active: lastActive,
        message_count: Math.max(
          liveStatus.runtimeSummary?.messageCount ?? 0,
          hasHistory ? 1 : 0,
        ),
        input_tokens: 0,
        output_tokens: 0,
        estimated_cost_usd: null,
        is_active: isLive,
        profile: agent.name,
      };

      out.push(synthetic);
      seenAgentNames.add(agent.name);
      botAgentBySessionId.set(synthetic.id, agent);
      botVisualStateBySessionId.set(synthetic.id, liveStatus.visualState);
    }
  }

  return {
    sessions: out,
    botAgentBySessionId,
    botVisualStateBySessionId,
  };
}
