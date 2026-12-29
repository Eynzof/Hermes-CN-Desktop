import type { SessionSummary } from "@hermes/protocol";
import { isAgentChatActive } from "@/components/bots/agent-roster-section";
import {
  BOT_CHAT_TITLE,
  rememberedAgentCanonicalSession,
  type Agent,
} from "@/lib/bots/roster";
import { sessionProfileOf } from "@/lib/session-profile";
import { resolveSessionTitleOverride } from "@/lib/session-ui-state";
import {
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

const EMPTY_AGENT_MAP: ReadonlyMap<string, Agent> = new Map();
const EMPTY_VISUAL_MAP: ReadonlyMap<string, SessionVisualState> = new Map();

/**
 * Find the owning Agent if a session row is a Bot persistent (canonical) chat.
 * Matches by canonical id / resolvedId / remembered id, or by `"Bot Chat"` title under an Agent profile.
 */
export function matchBotCanonicalAgent(
  session: SessionSummary,
  agents: readonly Agent[],
  fallbackProfile: string,
): Agent | undefined {
  const owner = session.profile ?? sessionProfileOf(session.id) ?? fallbackProfile;
  for (const agent of agents) {
    if (agent.name === owner && isAgentChatActive(agent, session.id)) {
      return agent;
    }
    if (session.title === BOT_CHAT_TITLE && agent.name === owner) {
      return agent;
    }
  }
  return undefined;
}

/**
 * Returns true when `session` is an Agent persistent (canonical) chat that belongs
 * exclusively inside the「智能体」rail and must stay decoupled from the「对话」list.
 */
export function isBotCanonicalSession(
  session: SessionSummary,
  agents: readonly Agent[],
  fallbackProfile: string,
): boolean {
  if (matchBotCanonicalAgent(session, agents, fallbackProfile)) {
    return true;
  }
  if (session.title === BOT_CHAT_TITLE) {
    return true;
  }
  const owner = session.profile ?? sessionProfileOf(session.id) ?? fallbackProfile;
  const remembered = rememberedAgentCanonicalSession(owner);
  if (remembered && sessionIdMatches(remembered, session.id)) {
    return true;
  }
  return false;
}

/**
 * Build the「对话」sidebar session list by merging regular multi-profile sessions
 * with live runtime summaries while strictly excluding Agent persistent chats.
 *
 * Agent persistent sessions live exclusively under the「智能体」rail (UI-level decoupling).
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
  const { rawSessions, titleOverrides, agents, activeProfile, summaryBySession } = params;

  const baseMerged = mergeLiveRuntimeSummaries(
    rawSessions.map((sess) => {
      const owner = sess.profile ?? sessionProfileOf(sess.id) ?? activeProfile;
      const override = resolveSessionTitleOverride(titleOverrides, sess.id, owner);
      return override ? { ...sess, title: override } : sess;
    }),
    summaryBySession,
  );

  const out: SessionSummary[] = [];
  for (const sess of baseMerged) {
    if (isBotCanonicalSession(sess, agents, activeProfile)) {
      continue;
    }
    out.push(sess);
  }

  return {
    sessions: out,
    botAgentBySessionId: EMPTY_AGENT_MAP,
    botVisualStateBySessionId: EMPTY_VISUAL_MAP,
  };
}
