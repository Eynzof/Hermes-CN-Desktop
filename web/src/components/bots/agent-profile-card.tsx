// 智能体（档案）资料卡：点常驻对话、群聊里的智能体头像弹出。头部是这个档案自己的头像、名字、@名字，
// 下面是简介、档案名、模型；底部按入口给不同的按钮。卡里打开的编辑框都作用在这个档案上，
// 不是当前激活的档案。各入口放哪些按钮见总控笔记 group-chat-polish/avatar-menu.zh.md。
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useSetAtom } from "jotai";
import {
  AiModelIcon,
  AiSkillsIcon,
  AiSoulIcon,
  ChatEditIcon,
  ChatMentionIcon,
  ImChatBubbleIcon,
} from "@hermes/icons";
import { Popover } from "@hermes/shared-ui";
import { ProfileModelDialog, ProfileSoulDialog } from "@/components/profiles/profile-editors";
import { useAgents, useOpenAgentChat } from "@/hooks/use-agents";
import { useActiveProfileName, useProfiles } from "@/hooks/use-profiles";
import { agentHandle, agentLabel, type Agent, type RosterProfile } from "@/lib/bots/roster";
import { newChatProfileAtom } from "@/lib/session-profile";
import { stripMarkdownPreview } from "@/lib/strip-markdown-preview";
import { AgentEditDialog } from "./agent-edit-dialog";
import card from "@/components/chat/assistant-profile-card.module.css";
import s from "./bots.module.css";

export type AgentDialogKind = "edit" | "soul" | "model";

/** 还不是智能体的档案也能编辑资料：按智能体的样子给编辑框；保存后它会成为智能体。 */
function asEditable(profile: RosterProfile, profiles: readonly RosterProfile[]): Agent {
  return {
    ...profile,
    meta: {},
    handle: agentHandle(profile.name, profiles.map((row) => row.name)),
    label: agentLabel(profile, null),
    hidden: false,
  };
}

/** 打开着的编辑框。只在打开时才去读名册和档案列表。 */
function AgentDialogHost({ kind, profile: name, onClose }: { kind: AgentDialogKind; profile: string; onClose: () => void }) {
  const { profiles, agents } = useAgents();
  const profilesQuery = useProfiles();
  const summaries = profilesQuery.data ?? [];
  const summary = summaries.find((row) => row.name === name);
  const missingSummary = kind !== "edit" && !profilesQuery.isPending && !summary;

  useEffect(() => {
    if (missingSummary) onClose();
  }, [missingSummary, onClose]);

  if (kind === "edit") {
    const agent = agents.find((row) => row.name === name);
    const profile = agent ?? profiles.find((row) => row.name === name);
    // 主档案还不是智能体时不编辑资料：一保存就会把主档案变成智能体（见 canEditAgentProfile）。
    if (!profile || !canEditAgentProfile(profile, agent)) return null;
    return (
      <AgentEditDialog
        key={profile.name}
        agent={agent ?? asEditable(profile, profiles)}
        note={agent ? undefined : `${agentLabel(profile, null)} 还不是智能体：保存后 TA 会成为智能体，出现在侧栏的智能体列表里。`}
        onClose={onClose}
      />
    );
  }
  if (!summary) return null;
  return kind === "soul" ? (
    <ProfileSoulDialog profile={summary} onClose={onClose} />
  ) : (
    <ProfileModelDialog profile={summary} onClose={onClose} />
  );
}

/**
 * 「编辑资料」能不能给这个档案用。资料（挑的团子、头衔）写在 `hermes-bots` 标记里，一写就成了智能体；
 * 主档案还不是智能体时不给编辑资料，免得把主档案变成智能体（人格、模型、技能照常能改）。
 * 规则见总控笔记 group-chat-polish/avatar-menu.zh.md 末尾。
 */
export function canEditAgentProfile(profile: { isDefault: boolean } | undefined, agent: unknown): boolean {
  if (!profile) return false;
  return !!agent || !profile.isDefault;
}

export type OpenAgentDialog = (kind: AgentDialogKind, profile: string) => void;

/**
 * 编辑某个档案的资料、人格、模型的三个编辑框。`open` 打开，`element` 放进页面里。
 * 资料卡、侧栏智能体菜单共用。
 */
export function useAgentDialogs(): {
  open: OpenAgentDialog;
  element: ReactNode;
} {
  const [current, setCurrent] = useState<{ kind: AgentDialogKind; profile: string } | null>(null);
  const open = useCallback<OpenAgentDialog>((kind, profile) => setCurrent({ kind, profile }), []);
  const close = useCallback(() => setCurrent(null), []);
  return {
    open,
    element: current ? <AgentDialogHost kind={current.kind} profile={current.profile} onClose={close} /> : null,
  };
}

const AgentDialogsContext = createContext<OpenAgentDialog | null>(null);

/** 读取页面级 AgentDialogsProvider 提供的弹窗调度器；未包裹时返回 null 安全降级。 */
export function useOpenAgentDialog(): OpenAgentDialog | null {
  return useContext(AgentDialogsContext);
}

/**
 * 把资料卡打开的编辑框放到页面一级：群聊里「正在回复…」那一行答完就没了，
 * 编辑框要是挂在那一行的资料卡下面会跟着消失，没保存的修改也丢了。
 */
export function AgentDialogsProvider({ children }: { children: ReactNode }) {
  const dialogs = useAgentDialogs();
  return (
    <AgentDialogsContext.Provider value={dialogs.open}>
      {children}
      {dialogs.element}
    </AgentDialogsContext.Provider>
  );
}

/** 卡片底部图标按钮。 */
export type AgentCardAction = "mention" | "chat" | "edit" | "soul" | "model" | "skills";
/** 图标按钮下面的一行文字链接。 */
export type AgentCardLink = "soul" | "model" | "skills" | "profiles";

const ACTION_LABEL: Record<AgentCardAction, string> = {
  mention: "@ 此成员",
  chat: "发消息",
  edit: "编辑资料",
  soul: "编辑人格",
  model: "模型设置",
  skills: "管理技能",
};

const LINK_LABEL: Record<AgentCardLink, string> = {
  soul: "编辑人格",
  model: "模型设置",
  skills: "管理技能",
  profiles: "档案设置",
};

function ActionIcon({ action }: { action: AgentCardAction }) {
  switch (action) {
    case "mention":
      return <ChatMentionIcon size={20} aria-hidden />;
    case "chat":
      return <ImChatBubbleIcon size={20} aria-hidden />;
    case "edit":
      return <ChatEditIcon size={20} aria-hidden />;
    case "soul":
      return <AiSoulIcon size={20} aria-hidden />;
    case "model":
      return <AiModelIcon size={20} aria-hidden />;
    case "skills":
      return <AiSkillsIcon size={20} aria-hidden />;
  }
}

interface AgentProfileCardProps {
  /** 档案名。 */
  profile: string;
  /** 卡上显示的名字（群里是成员现在的名字）。 */
  name: string;
  /** @ 名字；不给就按档案名算。 */
  handle?: string;
  /** 远端 peer 成员：不查询本机同名档案，也不允许触发任何本机编辑/配置动作。 */
  remote?: boolean;
  /** 卡头的大头像（64px）。 */
  avatar: ReactNode;
  /** 弹出资料卡的按钮（作为 Popover.Trigger 渲染）。 */
  trigger: ReactNode;
  actions: readonly AgentCardAction[];
  links?: readonly AgentCardLink[];
  onMention?: (handle: string) => void;
  /** 打开单独对话失败时说一声。 */
  onError?: (message: string) => void;
  side?: "right" | "bottom";
}

export function AgentProfileCard({
  profile: profileName,
  name,
  handle,
  remote = false,
  avatar,
  trigger,
  actions,
  links = [],
  onMention,
  onError,
  side = "right",
}: AgentProfileCardProps) {
  const navigate = useNavigate();
  const { profiles, agents } = useAgents();
  const agent = remote ? undefined : agents.find((row) => row.name === profileName);
  const profile = remote ? undefined : (agent ?? profiles.find((row) => row.name === profileName));
  const openChat = useOpenAgentChat();
  const activeProfile = useActiveProfileName();
  const setNewChatProfile = useSetAtom(newChatProfileAtom);
  const shared = useContext(AgentDialogsContext);
  const local = useAgentDialogs();
  const openDialog = shared ?? local.open;
  const shownHandle = handle ?? agent?.handle ?? agentHandle(profileName, profiles.map((row) => row.name));
  const title = agent && typeof agent.meta.title === "string" ? agent.meta.title.trim() : "";
  const description = stripMarkdownPreview(profile?.description) || (profile?.description ?? "").trim();
  // 名册还没拉到时不说「不在了」；远端 peer 本身不在本机名册里。
  const missing = !remote && !profile && profiles.length > 0;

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

  const run = (action: AgentCardAction | AgentCardLink) => {
    if (remote && action !== "mention") return;
    switch (action) {
      case "mention":
        onMention?.(shownHandle);
        return;
      case "chat":
        chat();
        return;
      case "edit":
      case "soul":
      case "model":
        openDialog(action, profileName);
        return;
      case "skills":
        navigate(`/skills?profile=${encodeURIComponent(profileName)}`);
        return;
      case "profiles":
        navigate(`/profiles?profile=${encodeURIComponent(profileName)}`);
        return;
    }
  };
  const needsProfile = (action: AgentCardAction | AgentCardLink) => action !== "mention" && !profile;
  // 主档案还不是智能体：不给「编辑资料」（档案还没拉到时先照常显示、按钮不可点）。
  const shownActions = actions.filter((action) => action !== "edit" || !profile || canEditAgentProfile(profile, agent));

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
            onCloseAutoFocus={(event) => {
              event.preventDefault();
            }}
          >
            <div className={card.head}>
              {avatar}
              <div className={card.headText}>
                <div className={card.name}>{name}</div>
                <div className={card.sub}>@{shownHandle}</div>
              </div>
            </div>

            {description ? <p className={s.cardDescription}>{description}</p> : null}

            <div className={card.divider} />
            {remote ? (
              <div className={card.infoRow}>
                <span className={card.infoLabel}>来源</span>
                <span className={card.infoValue}>远端成员</span>
              </div>
            ) : null}
            <div className={card.infoRow}>
              <span className={card.infoLabel}>档案</span>
              <span className={card.infoValue}>{profileName}</span>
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
            {missing ? <p className={s.cardDescription}>这个档案已经不在了，只能在群里 @ TA。</p> : null}

            <div className={card.divider} />
            <div className={card.actions}>
              {shownActions.map((action) => (
                <Popover.Close asChild key={action}>
                  <button type="button" className={card.action} disabled={needsProfile(action)} onClick={() => run(action)}>
                    <ActionIcon action={action} />
                    <span>{ACTION_LABEL[action]}</span>
                  </button>
                </Popover.Close>
              ))}
            </div>
            {links.length ? (
              <div className={s.cardLinks}>
                {links.map((link) => (
                  <Popover.Close asChild key={link}>
                    <button type="button" disabled={needsProfile(link)} onClick={() => run(link)}>
                      {LINK_LABEL[link]}
                    </button>
                  </Popover.Close>
                ))}
              </div>
            ) : null}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {shared ? null : local.element}
    </>
  );
}
