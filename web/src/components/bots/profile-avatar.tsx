import { useAgents } from "@/hooks/use-agents";
import { AgentAvatar } from "./agent-avatar";

/**
 * 按档案名显示头像：档案上传过图片就用图片，是智能体且挑过团子就用挑的，否则按档案名分团子。
 * 建群、群设置、群列表这些只知道档案名的地方用，和侧栏、对话里的头像一致。
 */
export function ProfileAvatar({ profile, size = 28 }: { profile: string; size?: number }) {
  const { profiles, agents } = useAgents();
  const agent = agents.find((row) => row.name === profile);
  const row = agent ?? profiles.find((item) => item.name === profile);
  return (
    <AgentAvatar
      agent={{ name: profile, label: agent?.label ?? profile, hasAvatar: row?.hasAvatar ?? false, blob: agent?.blob }}
      size={size}
    />
  );
}
