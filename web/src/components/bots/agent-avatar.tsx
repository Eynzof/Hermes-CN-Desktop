import { useState, type RefObject } from "react";
import { useAgentAvatar } from "@/hooks/use-agents";
import { blobAvatarImageUrl, blobIdOf } from "@/lib/bots/blob-avatars";
import type { Agent } from "@/lib/bots/roster";
import { BlobAvatar, type BlobMotionState, type BlobMotionTier } from "./blob-avatar";
import s from "./bots.module.css";

export type AvatarAgent = Pick<Agent, "name" | "label" | "hasAvatar"> & {
  blob?: string;
  avatarDataUrl?: string | null;
};

export interface AvatarMotionOptions {
  state?: BlobMotionState;
  tier?: BlobMotionTier;
  trackRef?: RefObject<HTMLElement | null>;
  enterDelayMs?: number;
}

/** 智能体用哪个团子：自己挑过就用挑的，否则按档案名固定分一个。 */
export function agentBlobOf(agent: Pick<AvatarAgent, "name" | "blob">): string {
  return agent.blob ?? blobIdOf(agent.name);
}

/** 团子头像的图片地址（带方框底色），对话里的头像位用。 */
export function agentBlobAvatarUrl(agent: Pick<AvatarAgent, "name" | "blob">): string {
  return blobAvatarImageUrl(agentBlobOf(agent));
}

/** 团子头像（不取上传的图片）。 */
export function AgentBlobAvatar({
  agent,
  size = 28,
  state,
  tier,
  trackRef,
  enterDelayMs,
}: { agent: Pick<AvatarAgent, "name" | "blob">; size?: number } & AvatarMotionOptions) {
  return (
    <BlobAvatar
      id={agentBlobOf(agent)}
      size={size}
      state={state}
      tier={tier}
      trackRef={trackRef}
      enterDelayMs={enterDelayMs}
    />
  );
}

/** 智能体头像：上传过图片就用静态图片，否则团子。图片显示不出来（坏图）也退回具备活球能力的团子。 */
export function AgentAvatar({
  agent,
  size = 28,
  state,
  tier,
  trackRef,
  enterDelayMs,
}: { agent: AvatarAgent; size?: number } & AvatarMotionOptions) {
  const inlineAvatarUrl = typeof agent.avatarDataUrl === "string" ? agent.avatarDataUrl.trim() : "";
  const avatar = useAgentAvatar(inlineAvatarUrl ? null : agent);
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
  // 优先渲染内联 Data URL（如默认助手自定义头像），不触发多余网络请求；
  // 否则仅在名册说有头像时使用上传缓存图；加载失败时平滑回退具备活球能力的团子。
  const src = inlineAvatarUrl || (agent.hasAvatar ? avatar.data : null);
  if (src && src !== brokenSrc) {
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
  return (
    <AgentBlobAvatar
      agent={agent}
      size={size}
      state={state}
      tier={tier}
      trackRef={trackRef}
      enterDelayMs={enterDelayMs}
    />
  );
}

/** 对话里显示的智能体头像地址。 */
export function useAgentAvatarUrl(agent: AvatarAgent | null | undefined): string | undefined {
  const inlineAvatarUrl = typeof agent?.avatarDataUrl === "string" ? agent.avatarDataUrl.trim() : "";
  const avatar = useAgentAvatar(inlineAvatarUrl ? null : agent);
  if (!agent) return undefined;
  return (inlineAvatarUrl || (agent.hasAvatar ? avatar.data : null)) ?? agentBlobAvatarUrl(agent);
}
