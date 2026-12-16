import { MemberAvatar, avatarToneOf } from "@/components/group-chat/member-avatar";
import { useAgentAvatar } from "@/hooks/use-agents";
import type { Agent } from "@/lib/bots/roster";
import s from "./bots.module.css";

/** 和群聊头像同一套颜色（persimmon、moss、sky、plum、amber、rust），给需要图片地址的地方用。 */
const TONE_HEX = ["#ff7a3d", "#10b981", "#6e9bd1", "#b58dc4", "#f59e0b", "#ef4444"] as const;

function escapeXml(value: string): string {
  return value.replace(/[<>&"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/** 首字头像的图片地址（SVG），对话里的头像位用。 */
export function agentInitialAvatarUrl(label: string, seed: string): string {
  const initial = escapeXml(Array.from(label.trim())[0]?.toUpperCase() ?? "?");
  const color = TONE_HEX[avatarToneOf(seed)] ?? TONE_HEX[0];
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">`
    + `<rect width="64" height="64" fill="${color}"/>`
    + `<text x="32" y="33" fill="#fff" font-size="30" font-weight="650" text-anchor="middle" dominant-baseline="middle"`
    + ` font-family="-apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif">${initial}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** 智能体头像：上传过图片就用图片，否则首字头像。 */
export function AgentAvatar({ agent, size = 28 }: { agent: Pick<Agent, "name" | "label" | "hasAvatar">; size?: number }) {
  const avatar = useAgentAvatar(agent);
  if (avatar.data) {
    return <img className={s.avatarImage} src={avatar.data} width={size} height={size} alt="" aria-hidden="true" />;
  }
  return <MemberAvatar name={agent.label} seed={agent.name} size={size} />;
}

/** 对话里显示的智能体头像地址。 */
export function useAgentAvatarUrl(agent: Pick<Agent, "name" | "label" | "hasAvatar"> | null | undefined): string | undefined {
  const avatar = useAgentAvatar(agent);
  if (!agent) return undefined;
  return avatar.data ?? agentInitialAvatarUrl(agent.label, agent.name);
}
