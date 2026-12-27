import {
  BOT_CHAT_TITLE,
  agentOfChat,
  rememberedAgentCanonicalSession,
  type Agent,
} from "./roster";
import { sessionIdMatches } from "@/lib/session-activity";

/**
 * 这个对话是不是某个智能体的常驻对话。两种认法，任一成立就算：
 * - 会话标题正好是 `Bot Chat`，而且所属档案是智能体（内核也是按标题认的）；
 * - 名册登记（或本机刚创建并记住）的常驻对话就是它（刚建好、标题还没刷新到列表里时靠这个）。
 */
export function chatAgentOf(
  agents: readonly Agent[],
  chat: { profile: string; title?: string | null; sessionIds: ReadonlyArray<string | null | undefined> },
): Agent | undefined {
  const owner = agents.find((agent) => agent.name === chat.profile);
  if (!owner) return undefined;
  if (chat.title === BOT_CHAT_TITLE) return owner;
  const remembered = rememberedAgentCanonicalSession(owner.name);
  for (const id of chat.sessionIds) {
    if (agentOfChat([owner], id, chat.profile)) return owner;
    if (remembered && id && sessionIdMatches(remembered, id)) return owner;
  }
  return undefined;
}

/** `/new`、`/reset`（可带参数）。常驻对话里它们改成压缩上下文。 */
export function isFreshStartCommand(text: string): boolean {
  return /^\/(?:new|reset)(?:\s|$)/i.test(text.trim());
}
