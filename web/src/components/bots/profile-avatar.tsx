import { useAgents } from "@/hooks/use-agents";
import { AgentAvatar, type AvatarMotionOptions } from "./agent-avatar";
import { BlobAvatar } from "./blob-avatar";
import { blobIdOf } from "@/lib/bots/blob-avatars";

/**
 * 按档案名显示头像：档案上传过图片就用图片，是智能体且挑过团子就用挑的，否则按档案名分团子。
 * 建群、群设置、群列表这些只知道档案名的地方用，和侧栏、对话里的头像一致。
 * 名册里查不到这个档案（比如已经删了）时，给了 `fallbackSeed` 就按它分团子。
 */
export function ProfileAvatar({
  profile,
  fallbackSeed,
  size = 28,
  state,
  tier,
  trackRef,
  enterDelayMs,
}: {
  profile: string;
  fallbackSeed?: string;
  size?: number;
} & AvatarMotionOptions) {
  const { profiles, agents } = useAgents();
  const agent = agents.find((row) => row.name === profile);
  const row = agent ?? profiles.find((item) => item.name === profile);
  if (!row && fallbackSeed) {
    return (
      <BlobAvatar
        id={blobIdOf(fallbackSeed)}
        size={size}
        state={state}
        tier={tier}
        trackRef={trackRef}
        enterDelayMs={enterDelayMs}
      />
    );
  }
  return (
    <AgentAvatar
      agent={{ name: profile, label: agent?.label ?? profile, hasAvatar: row?.hasAvatar ?? false, blob: agent?.blob }}
      size={size}
      state={state}
      tier={tier}
      trackRef={trackRef}
      enterDelayMs={enterDelayMs}
    />
  );
}
