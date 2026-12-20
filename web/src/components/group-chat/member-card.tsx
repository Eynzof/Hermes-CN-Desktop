// 群成员资料卡：点群里成员的头像（时间线、正在回复行、成员栏）弹出。样子和普通对话里点 Hermes 头像的资料卡一样，
// 底部是「@ 此成员 / 发消息 / 编辑资料」。头像、名字跟着智能体自己的资料走，在这里改完群里马上换。
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useSetAtom } from "jotai";
import { AtSign, MessageCircle, Pencil } from "lucide-react";
import { Popover } from "@hermes/shared-ui";
import type { GroupRoomMember } from "@hermes/protocol";
import { AgentAvatar } from "@/components/bots/agent-avatar";
import { AgentEditDialog } from "@/components/bots/agent-edit-dialog";
import { useAgents, useOpenAgentChat } from "@/hooks/use-agents";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { agentHandle, agentLabel, type Agent, type RosterProfile } from "@/lib/bots/roster";
import { memberLabel } from "@/lib/group-chat/roster";
import { newChatProfileAtom } from "@/lib/session-profile";
import { MemberAvatar } from "./member-avatar";
import card from "@/components/chat/assistant-profile-card.module.css";
import s from "./group-timeline.module.css";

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
  const agent = directory.agents.find((row) => row.name === member.profile);
  const profile = agent ?? directory.profiles.find((row) => row.name === member.profile);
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

/** 还不是智能体的档案也能编辑资料：按智能体的样子给编辑框；改头衔或颜色时会把它加进智能体列表。 */
function asEditable(profile: RosterProfile, directory: Directory): Agent {
  return {
    ...profile,
    meta: {},
    handle: agentHandle(profile.name, directory.profiles.map((row) => row.name)),
    label: agentLabel(profile, null),
    hidden: false,
  };
}

/** 群里的成员头像：智能体上传过头像就用图片，选过颜色就用那个颜色，否则首字头像。 */
export function GroupMemberAvatar({ member, size = 28 }: { member: GroupRoomMember; size?: number }) {
  const { agent, name } = useMemberIdentity(member);
  if (agent) return <AgentAvatar agent={agent} size={size} />;
  return <MemberAvatar name={name} seed={member.member_id} size={size} />;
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

export function GroupMemberCard({ member, trigger, onMention, onError, side = "right" }: GroupMemberCardProps) {
  const navigate = useNavigate();
  const directory = useContext(DirectoryContext);
  const { profile, agent, name } = identityOf(directory, member);
  const openChat = useOpenAgentChat();
  const activeProfile = useActiveProfileName();
  const setNewChatProfile = useSetAtom(newChatProfileAtom);
  const [editing, setEditing] = useState<Agent | null>(null);

  const title = agent && typeof agent.meta.title === "string" ? agent.meta.title.trim() : "";
  const description = (agent?.description ?? profile?.description ?? "").trim();

  const chat = () => {
    if (!profile) return;
    if (agent) {
      openChat.mutate(agent.name, { onError: (error) => onError?.(`没能打开和 ${name} 的对话：${error.message}`) });
      return;
    }
    // 还不是智能体的档案：在首页开一个发给它的新对话（不切换当前档案）。
    setNewChatProfile(profile.name === activeProfile ? null : profile.name);
    navigate("/");
  };

  return (
    <>
      <Popover.Root>
        <Popover.Trigger asChild>{trigger}</Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            className={card.card}
            side={side}
            align="start"
            sideOffset={8}
            collisionPadding={12}
            role="dialog"
            aria-label={`${name} 资料卡`}
          >
            <div className={card.head}>
              <GroupMemberAvatar member={member} size={64} />
              <div className={card.headText}>
                <div className={card.name}>{name}</div>
                <div className={card.sub}>@{member.handle}</div>
              </div>
            </div>

            {description ? <p className={s.cardDescription}>{description}</p> : null}

            <div className={card.divider} />
            <div className={card.infoRow}>
              <span className={card.infoLabel}>档案</span>
              <span className={card.infoValue}>{member.profile}</span>
            </div>
            {title && title !== name ? (
              <div className={card.infoRow}>
                <span className={card.infoLabel}>头衔</span>
                <span className={card.infoValue}>{title}</span>
              </div>
            ) : null}
            {profile?.model ? (
              <div className={card.infoRow}>
                <span className={card.infoLabel}>模型</span>
                <span className={card.infoValue}>{profile.model}</span>
              </div>
            ) : null}
            {!profile && directory.profiles.length ? (
              <p className={s.cardDescription}>这个档案已经不在了，只能在群里 @ TA。</p>
            ) : null}

            <div className={card.divider} />
            <div className={card.actions}>
              <Popover.Close asChild>
                <button type="button" className={card.action} onClick={() => onMention(member.handle)}>
                  <AtSign size={20} aria-hidden />
                  <span>@ 此成员</span>
                </button>
              </Popover.Close>
              <Popover.Close asChild>
                <button type="button" className={card.action} disabled={!profile} onClick={chat}>
                  <MessageCircle size={20} aria-hidden />
                  <span>发消息</span>
                </button>
              </Popover.Close>
              <Popover.Close asChild>
                <button
                  type="button"
                  className={card.action}
                  disabled={!profile}
                  onClick={() => profile && setEditing(agent ?? asEditable(profile, directory))}
                >
                  <Pencil size={20} aria-hidden />
                  <span>编辑资料</span>
                </button>
              </Popover.Close>
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {editing ? (
        <AgentEditDialog
          key={editing.name}
          agent={editing}
          note={agent ? undefined : `${name} 还不是智能体：改头衔或颜色后，TA 会出现在侧栏的智能体列表里。`}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </>
  );
}
