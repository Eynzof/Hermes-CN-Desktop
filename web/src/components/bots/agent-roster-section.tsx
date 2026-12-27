import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Popover } from "@hermes/shared-ui";
import {
  AiModelIcon,
  AiSoulIcon,
  ChatEditIcon,
  ChatMoreIcon,
  CtrlPlusIcon,
  UiEyeOffIcon,
} from "@hermes/icons";
import { useAgents, useOpenAgentChat, useUpdateAgent } from "@/hooks/use-agents";
import { sessionIdMatches } from "@/lib/session-activity";
import { stripMarkdownPreview } from "@/lib/strip-markdown-preview";
import type { Agent } from "@/lib/bots/roster";
import sidebar from "@/components/app-shell/workbench-sidebar.module.css";
import menu from "@/components/session-actions/session-actions.module.css";
import { AgentAvatar } from "./agent-avatar";
import { useAgentDialogs, type AgentDialogKind } from "./agent-profile-card";
import s from "./bots.module.css";

/** 侧栏里的时间：今天显示时分，更早显示几月几日。 */
export function agentActivityText(unixSec: number, now = new Date()): string {
  if (!unixSec) return "";
  const d = new Date(unixSec * 1000);
  if (d.toDateString() === now.toDateString()) {
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export function isAgentChatActive(agent: Agent, activeSessionId: string | null): boolean {
  if (!activeSessionId || !agent.canonical) return false;
  return sessionIdMatches(agent.canonical.resolvedId, activeSessionId) || sessionIdMatches(agent.canonical.id, activeSessionId);
}

function AgentRow({
  agent,
  active,
  opening,
  onOpen,
  onHide,
  onEdit,
  onDialog,
}: {
  agent: Agent;
  active: boolean;
  opening: boolean;
  onOpen: () => void;
  onHide: () => void;
  onEdit: () => void;
  /** 编辑这个智能体自己的人格、模型。 */
  onDialog: (kind: AgentDialogKind) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const preview = stripMarkdownPreview(agent.canonical?.preview) || "还没聊过";
  const when = agentActivityText(agent.canonical?.lastActive ?? 0);
  return (
    <div
      className={sidebar.sessionRow}
      data-active={active ? "true" : undefined}
      aria-busy={opening ? "true" : undefined}
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
      title={`和 ${agent.label} 的常驻对话`}
    >
      <span className={s.rosterAvatar}>
        <AgentAvatar agent={agent} size={24} />
      </span>
      <div className={sidebar.rowMain}>
        <div className={sidebar.ttl}>
          <span className={sidebar.ttlText}>{agent.label}</span>
        </div>
        <div className={sidebar.meta}>
          <span className={s.rosterPreview}>{preview}</span>
          {when ? <span className={s.rosterWhen}>{when}</span> : null}
        </div>
      </div>
      <Popover.Root open={menuOpen} onOpenChange={setMenuOpen}>
        <Popover.Trigger asChild>
          <button
            type="button"
            className={sidebar.rowMore}
            aria-label={`${agent.label} 的操作`}
            title="智能体操作"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
          >
            <ChatMoreIcon size={16} />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            className={menu.rowMenu}
            align="end"
            side="bottom"
            sideOffset={4}
            role="menu"
            onClick={(event) => event.stopPropagation()}
          >
            <Popover.Close asChild>
              <button type="button" role="menuitem" onClick={onHide}>
                <UiEyeOffIcon size={12} /> 从侧栏隐藏
              </button>
            </Popover.Close>
            <Popover.Close asChild>
              <button type="button" role="menuitem" onClick={onEdit}>
                <ChatEditIcon size={12} /> 编辑智能体
              </button>
            </Popover.Close>
            <Popover.Close asChild>
              <button type="button" role="menuitem" onClick={() => onDialog("soul")}>
                <AiSoulIcon size={12} /> 编辑人格
              </button>
            </Popover.Close>
            <Popover.Close asChild>
              <button type="button" role="menuitem" onClick={() => onDialog("model")}>
                <AiModelIcon size={12} /> 模型设置
              </button>
            </Popover.Close>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}

/**
 * 侧栏的「智能体」一段：每个智能体一行，点开就是它的常驻对话。
 * 还没有智能体时整段不显示，不用 Bot 模式的人侧栏和以前一样。
 */
export function AgentRosterSection({
  activeSessionId,
  showHeader = true,
}: {
  activeSessionId: string | null;
  showHeader?: boolean;
}) {
  const navigate = useNavigate();
  const { visible, hidden } = useAgents();
  const open = useOpenAgentChat();
  const update = useUpdateAgent();
  const dialogs = useAgentDialogs();

  if (visible.length === 0 && hidden.length === 0) return null;

  return (
    <section className={sidebar.section} aria-label="智能体">
      {showHeader ? (
        <div className={s.rosterHeading}>
          <h2 className={sidebar.workbenchHeading}>智能体</h2>
          <button
            type="button"
            className={s.rosterAdd}
            onClick={() => navigate("/agents?new=1")}
            title="新建智能体"
            aria-label="新建智能体"
          >
            <CtrlPlusIcon size={12} />
          </button>
        </div>
      ) : null}
      {visible.map((agent) => (
        <AgentRow
          key={agent.name}
          agent={agent}
          active={isAgentChatActive(agent, activeSessionId)}
          opening={open.isPending && open.variables === agent.name}
          onOpen={() => open.mutate(agent.name)}
          onHide={() => update.mutate({ name: agent.name, patch: { hidden: true } })}
          onEdit={() => navigate(`/agents?edit=${encodeURIComponent(agent.name)}`)}
          onDialog={(kind) => dialogs.open(kind, agent.name)}
        />
      ))}
      {hidden.length > 0 ? (
        <button type="button" className={sidebar.sideItem} onClick={() => navigate("/agents")}>
          <span className={sidebar.sideItemIcon}>
            <UiEyeOffIcon size={12} />
          </span>
          <span className={sidebar.sideItemLabel}>已隐藏 {hidden.length} 个</span>
        </button>
      ) : null}
      {dialogs.element}
      {open.error ? (
        <div className={s.rosterError} role="alert">
          没能打开对话：{open.error.message}
        </div>
      ) : null}
    </section>
  );
}
