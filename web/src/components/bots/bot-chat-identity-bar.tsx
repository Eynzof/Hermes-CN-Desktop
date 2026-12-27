import { useRef } from "react";
import { useNavigate } from "react-router-dom";
import {
  ChatEditIcon,
  CtrlArrowRightIcon,
  CtrlChevronDownIcon,
} from "@hermes/icons";
import type { Agent } from "@/lib/bots/roster";
import { AgentAvatar } from "./agent-avatar";
import type { BlobMotionState } from "./blob-avatar";
import { AgentProfileCard, useAgentDialogs } from "./agent-profile-card";
import s from "./bot-chat-identity-bar.module.css";

export interface BotChatIdentityBarProps {
  agent: Agent;
  /** 联动当前会话运行状态（idle / thinking / tool / done / attention / error）。 */
  motionState?: BlobMotionState;
}

/**
 * Lightweight in-place Bot identity strip rendered inside `ChatFrostedHeader`
 * when viewing a Bot canonical conversation inside「对话」(`/tasks/:id`).
 *
 * Keeps the user inside「对话」while surfacing Bot avatar, display name,
 * `@handle · 常驻对话`, profile badge, profile card popover, quick edit dialog,
 * and a subtle shortcut to `/agents`.
 */
export function BotChatIdentityBar({ agent, motionState = "idle" }: BotChatIdentityBarProps) {
  const navigate = useNavigate();
  const dialogs = useAgentDialogs();
  const identityBtnRef = useRef<HTMLButtonElement | null>(null);

  return (
    <>
      <div
        className={s.bar}
        data-testid="bot-chat-identity-bar"
        data-agent-name={agent.name}
        data-no-drag
      >
        <AgentProfileCard
          profile={agent.name}
          name={agent.label}
          handle={agent.handle}
          side="bottom"
          avatar={<AgentAvatar agent={agent} size={64} tier="hero" />}
          actions={["edit", "soul", "model"]}
          links={["skills", "profiles"]}
          trigger={
            <button
              ref={identityBtnRef}
              type="button"
              className={s.identityBtn}
              data-testid="bot-chat-identity-trigger"
              aria-label={`${agent.label}，查看智能体资料卡`}
              title={`查看 ${agent.label}（@${agent.handle}）的资料与设置`}
            >
              <span className={s.avatarWrap} aria-hidden="true">
                <AgentAvatar
                  agent={agent}
                  size={24}
                  state={motionState}
                  tier="hero"
                  trackRef={identityBtnRef}
                />
              </span>
              <span className={s.name}>{agent.label}</span>
              <span className={s.meta}>
                <span className={s.handle}>@{agent.handle}</span>
                <span className={s.sep} aria-hidden="true">
                  ·
                </span>
                <span className={s.kind}>常驻对话</span>
              </span>
              <span
                className={s.profilePill}
                data-testid="bot-chat-profile-pill"
                title={`所属档案：${agent.name}`}
              >
                <span className={s.pillText}>档案 {agent.name}</span>
              </span>
              <CtrlChevronDownIcon size={12} className={s.chevron} aria-hidden="true" />
            </button>
          }
        />

        <button
          type="button"
          className={s.actionBtn}
          data-testid="bot-chat-edit-btn"
          title={`编辑 ${agent.label}`}
          onClick={() => dialogs.open("edit", agent.name)}
        >
          <ChatEditIcon size={12} className={s.actionIcon} aria-hidden="true" />
          <span className={s.btnText}>编辑智能体</span>
        </button>

        <button
          type="button"
          className={s.manageLink}
          data-testid="bot-chat-manage-agents-link"
          title="前往智能体页配置和管理全部智能体"
          onClick={() => navigate("/agents")}
        >
          <span className={s.btnText}>管理智能体</span>
          <CtrlArrowRightIcon size={12} className={s.actionIcon} aria-hidden="true" />
        </button>
      </div>
      {dialogs.element}
    </>
  );
}
