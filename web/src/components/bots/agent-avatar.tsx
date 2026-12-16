import { useState } from "react";
import { MemberAvatar, avatarToneOf } from "@/components/group-chat/member-avatar";
import { useAgentAvatar } from "@/hooks/use-agents";
import { agentToneColor } from "@/lib/bots/agent-colors";
import type { Agent } from "@/lib/bots/roster";
import s from "./bots.module.css";

type AvatarAgent = Pick<Agent, "name" | "label" | "hasAvatar"> & { color?: string };

function escapeXml(value: string): string {
  return value.replace(/[<>&"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/** 首字头像用的颜色：自己选过就用选的，否则按名字固定一个色调（跟着主题）。 */
function fillOf(seed: string, color: string | undefined): string {
  return color ?? agentToneColor(avatarToneOf(seed));
}

/** 首字头像的图片地址（SVG），对话里的头像位用。 */
export function agentInitialAvatarUrl(label: string, seed: string, color?: string): string {
  const initial = escapeXml(Array.from(label.trim())[0]?.toUpperCase() ?? "?");
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">`
    + `<rect width="64" height="64" fill="${fillOf(seed, color)}"/>`
    + `<text x="32" y="33" fill="#fff" font-size="30" font-weight="650" text-anchor="middle" dominant-baseline="middle"`
    + ` font-family="-apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif">${initial}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** 首字头像（不取上传的图片）。编辑时预览颜色也用它。 */
export function AgentInitialAvatar({ agent, size = 28 }: { agent: Omit<AvatarAgent, "hasAvatar">; size?: number }) {
  return <MemberAvatar name={agent.label} seed={agent.name} size={size} color={agent.color} />;
}

/** 智能体头像：上传过图片就用图片，否则首字头像。图片显示不出来（坏图）也退回首字头像。 */
export function AgentAvatar({ agent, size = 28 }: { agent: AvatarAgent; size?: number }) {
  const avatar = useAgentAvatar(agent);
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
  // 名册说没有头像就不用缓存里的图（刚去掉头像时缓存里可能还有旧的）。
  if (agent.hasAvatar && avatar.data && avatar.data !== brokenSrc) {
    const src = avatar.data;
    return (
      <img
        className={s.avatarImage}
        src={src}
        width={size}
        height={size}
        alt=""
        aria-hidden="true"
        onError={() => setBrokenSrc(src)}
      />
    );
  }
  return <AgentInitialAvatar agent={agent} size={size} />;
}

/** 对话里显示的智能体头像地址。 */
export function useAgentAvatarUrl(agent: AvatarAgent | null | undefined): string | undefined {
  const avatar = useAgentAvatar(agent);
  if (!agent) return undefined;
  return (agent.hasAvatar ? avatar.data : null) ?? agentInitialAvatarUrl(agent.label, agent.name, agent.color);
}
