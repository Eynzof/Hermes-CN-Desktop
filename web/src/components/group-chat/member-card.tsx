// 群成员的头像、名字和资料卡：点群里成员的头像（时间线、正在回复行、成员栏）弹出资料卡（和智能体常驻对话里的同一张，
// 按钮不同）。头像、名字跟着智能体自己的资料走，在资料卡里改完群里马上换。
import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { GroupRoomMember } from "@hermes/protocol";
import { AgentAvatar, type AvatarMotionOptions } from "@/components/bots/agent-avatar";
import { AgentProfileCard } from "@/components/bots/agent-profile-card";
import { useAgents } from "@/hooks/use-agents";
import type { Agent, RosterProfile } from "@/lib/bots/roster";
import { memberLabel } from "@/lib/group-chat/roster";
import { resolveLocalMemberProfile } from "@/lib/group-chat/timeline";
import { MemberAvatar } from "./member-avatar";

/** 群成员对应的档案：是智能体时带上智能体资料。档案已经删掉时两样都没有。 */
export interface MemberIdentity {
  profile?: RosterProfile;
  agent?: Agent;
  /** 群里显示的名字：智能体用它现在的名字，否则用进群时记下的名字。 */
  name: string;
}

interface Directory {
  profiles: readonly RosterProfile[];
  agents: readonly Agent[];
}

const DirectoryContext = createContext<Directory>({ profiles: [], agents: [] });

/** 群页面顶层放一个：下面的头像、资料卡都从这里查成员的档案，不用各自去拉名册。 */
export function MemberDirectoryProvider({ children }: { children: ReactNode }) {
  const { profiles, agents } = useAgents();
  const value = useMemo(() => ({ profiles, agents }), [profiles, agents]);
  return <DirectoryContext.Provider value={value}>{children}</DirectoryContext.Provider>;
}

export function identityOf(directory: Directory, member: GroupRoomMember): MemberIdentity {
  const localProfile = resolveLocalMemberProfile(member);
  if (!localProfile) {
    return { profile: undefined, agent: undefined, name: memberLabel(member) };
  }
  const agent = directory.agents.find((row) => row.name === localProfile);
  const profile = agent ?? directory.profiles.find((row) => row.name === localProfile);
  return { profile, agent, name: agent?.label ?? memberLabel(member) };
}

export function useMemberIdentity(member: GroupRoomMember): MemberIdentity {
  return identityOf(useContext(DirectoryContext), member);
}

/** 成员现在显示的名字；成员已经不在群里（只有记录里的名字）时用 `fallback`。 */
export function useMemberName(member: GroupRoomMember | undefined, fallback: string): string {
  const directory = useContext(DirectoryContext);
  return member ? identityOf(directory, member).name : fallback;
}

/** 群里的成员头像：智能体上传过头像就用图片，否则它挑的团子；还不是智能体的按档案名分团子。 */
export function GroupMemberAvatar({
  member,
  size = 28,
  state,
  tier,
  trackRef,
  enterDelayMs,
}: { member: GroupRoomMember; size?: number } & AvatarMotionOptions) {
  const { agent, name } = useMemberIdentity(member);
  if (agent) {
    return (
      <AgentAvatar
        agent={agent}
        size={size}
        state={state}
        tier={tier}
        trackRef={trackRef}
        enterDelayMs={enterDelayMs}
      />
    );
  }
  return (
    <MemberAvatar
      name={name}
      seed={member.profile || member.member_id}
      size={size}
      state={state}
      tier={tier}
      trackRef={trackRef}
      enterDelayMs={enterDelayMs}
    />
  );
}

interface GroupMemberCardProps {
  member: GroupRoomMember;
  /** 弹出资料卡的按钮（作为 Popover.Trigger 渲染）。 */
  trigger: ReactNode;
  onMention: (handle: string) => void;
  /** 打开单独对话失败时说一声。 */
  onError?: (message: string) => void;
  side?: "right" | "bottom";
}

/** 群成员的资料卡：本机成员提供 @ / 发消息 / 编辑 / 人格 / 模型 / 技能；远端 peer 仅保留 @ 此成员，绝不绑定本机同名档案。 */
export function GroupMemberCard({ member, trigger, onMention, onError, side = "right" }: GroupMemberCardProps) {
  const { name } = useMemberIdentity(member);
  const localProfile = resolveLocalMemberProfile(member);
  const isLocal = Boolean(localProfile);
  return (
    <AgentProfileCard
      profile={localProfile ?? member.profile}
      name={name}
      handle={member.handle}
      remote={!isLocal}
      avatar={<GroupMemberAvatar member={member} size={64} />}
      trigger={trigger}
      actions={isLocal ? ["mention", "chat", "edit"] : ["mention"]}
      links={isLocal ? ["soul", "model", "skills"] : []}
      onMention={onMention}
      onError={onError}
      side={side}
    />
  );
}
