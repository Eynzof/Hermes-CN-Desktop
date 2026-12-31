import { useMemo, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import { useNavigate } from "react-router-dom";
import type { SessionSummary } from "@hermes/protocol";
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
import {
  chatSessionSummaryMapAtom,
  deriveSessionVisualState,
  findSummaryForSession,
  sessionIdMatches,
  type ChatSessionSummary,
  type ChatSessionSummaryMap,
  type SessionVisualState,
  type SessionVisualStatus,
  type SessionVisualStatusInput,
} from "@/lib/session-activity";
import { stripMarkdownPreview } from "@/lib/strip-markdown-preview";
import {
  BOT_CHAT_TITLE,
  rememberedAgentCanonicalSession,
  type Agent,
} from "@/lib/bots/roster";
import { cliDelegationsBySessionAtom } from "@/stores/cli-delegations";
import { subagentsBySessionAtom } from "@/stores/subagents";
import sidebar from "@/components/app-shell/workbench-sidebar.module.css";
import menu from "@/components/session-actions/session-actions.module.css";
import { AgentAvatar } from "./agent-avatar";
import type { BlobMotionState } from "./blob-avatar";
import { useAgentDialogs, type AgentDialogKind } from "./agent-profile-card";
import s from "./bots.module.css";

const IDLE_AGENT_VISUAL_STATE: SessionVisualState = {
  status: "completed",
  pendingHumanCount: 0,
  pendingApprovalCount: 0,
  waitingTaskCount: 0,
  interrupted: false,
};

const VISUAL_STATUS_PRIORITY: Record<SessionVisualStatus, number> = {
  needs_human: 4,
  running: 3,
  waiting: 2,
  error: 1,
  completed: 0,
};

function findSummaryMatchingSessionId(
  sessionId: string,
  summaryBySession: ChatSessionSummaryMap | undefined,
): ChatSessionSummary | undefined {
  if (!summaryBySession) return undefined;
  const direct = findSummaryForSession(sessionId, summaryBySession);
  if (direct) return direct;
  for (const [runtimeSessionId, summary] of Object.entries(summaryBySession)) {
    if (sessionIdMatches(sessionId, runtimeSessionId)) {
      return summary;
    }
  }
  return undefined;
}

function syntheticAgentSession(agent: Agent, sessionId: string): SessionSummary {
  return {
    id: sessionId,
    source: "gateway",
    user_id: null,
    model: agent.model,
    title: BOT_CHAT_TITLE,
    preview: agent.canonical?.preview,
    started_at: agent.canonical?.lastActive ?? 0,
    ended_at: null,
    end_reason: null,
    message_count: agent.canonical?.lastActive ? 1 : 0,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
    is_active: false,
  };
}

export interface AgentLiveStatus {
  visualState: SessionVisualState;
  runtimeSummary?: ChatSessionSummary;
}

export function resolveAgentLiveStatus(
  agent: Agent,
  visualInput: SessionVisualStatusInput,
): AgentLiveStatus {
  const candidates = [
    agent.canonical?.resolvedId,
    agent.canonical?.id,
    rememberedAgentCanonicalSession(agent.name),
  ].filter((id, idx, arr): id is string => Boolean(id) && arr.indexOf(id) === idx);

  if (candidates.length === 0) {
    return { visualState: IDLE_AGENT_VISUAL_STATE };
  }

  let bestVisual = IDLE_AGENT_VISUAL_STATE;
  let bestSummary: ChatSessionSummary | undefined;

  for (const candidateId of candidates) {
    const matchedSummary = findSummaryMatchingSessionId(candidateId, visualInput.summaryBySession);
    const derived = deriveSessionVisualState(syntheticAgentSession(agent, candidateId), {
      ...visualInput,
      // Ensure reverse-aliased runtime summaries also flow into deriveSessionVisualState.
      summaryBySession:
        matchedSummary && !visualInput.summaryBySession?.[candidateId]
          ? { ...visualInput.summaryBySession, [candidateId]: matchedSummary }
          : visualInput.summaryBySession,
    });
    if (
      VISUAL_STATUS_PRIORITY[derived.status] > VISUAL_STATUS_PRIORITY[bestVisual.status] ||
      (derived.status === bestVisual.status && !bestSummary && matchedSummary)
    ) {
      bestVisual = derived;
      bestSummary = matchedSummary;
    }
  }

  return { visualState: bestVisual, runtimeSummary: bestSummary };
}

interface AgentStatusPresentation {
  showDot: boolean;
  tooltip: string;
  liveText?: string;
}

function describeAgentLiveStatus(
  visualState: SessionVisualState,
  runtimeSummary?: ChatSessionSummary,
): AgentStatusPresentation {
  switch (visualState.status) {
    case "needs_human":
      return {
        showDot: true,
        tooltip: "等待确认",
        liveText:
          visualState.pendingApprovalCount > 0
            ? `等待确认 · ${visualState.pendingApprovalCount} 项审批`
            : "等待确认",
      };
    case "running": {
      const liveMsg = stripMarkdownPreview(runtimeSummary?.statusMessage, 120);
      return {
        showDot: true,
        tooltip: "正在处理",
        liveText: liveMsg || "正在回复…",
      };
    }
    case "waiting": {
      if (visualState.waitingTaskCount > 0) {
        return {
          showDot: true,
          tooltip: "等待后台任务",
          liveText: `等待后台子任务（${visualState.waitingTaskCount}）…`,
        };
      }
      const liveMsg = stripMarkdownPreview(runtimeSummary?.statusMessage, 120);
      if (visualState.waitingKind === "provider_wait") {
        return {
          showDot: true,
          tooltip: "等待模型响应",
          liveText: liveMsg || "等待模型响应…",
        };
      }
      if (visualState.waitingKind === "provider_retry") {
        return {
          showDot: true,
          tooltip: "等待模型重试",
          liveText: liveMsg || "等待模型重试…",
        };
      }
      if (visualState.waitingKind === "moa_aggregating") {
        return {
          showDot: true,
          tooltip: "等待模型汇总",
          liveText: liveMsg || "正在汇总多模型回复…",
        };
      }
      return {
        showDot: true,
        tooltip: "等待中",
        liveText: liveMsg || "等待中…",
      };
    }
    case "error": {
      const text = visualState.interrupted ? "已中断" : "运行出错";
      return { showDot: true, tooltip: text, liveText: text };
    }
    case "completed":
      return { showDot: false, tooltip: "" };
  }
}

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
  if (!activeSessionId) return false;
  if (agent.canonical) {
    if (
      sessionIdMatches(agent.canonical.resolvedId, activeSessionId) ||
      sessionIdMatches(agent.canonical.id, activeSessionId)
    ) {
      return true;
    }
  }
  const remembered = rememberedAgentCanonicalSession(agent.name);
  return remembered ? sessionIdMatches(remembered, activeSessionId) : false;
}

function AgentRow({
  agent,
  active,
  opening,
  liveStatus,
  onOpen,
  onHide,
  onEdit,
  onDialog,
}: {
  agent: Agent;
  active: boolean;
  opening: boolean;
  liveStatus: AgentLiveStatus;
  onOpen: () => void;
  onHide: () => void;
  onEdit: () => void;
  /** 编辑这个智能体自己的人格、模型。 */
  onDialog: (kind: AgentDialogKind) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const { visualState, runtimeSummary } = liveStatus;
  const blobState: BlobMotionState =
    visualState.status === "needs_human"
      ? "attention"
      : visualState.status === "error"
        ? "error"
        : visualState.status === "running" || visualState.status === "waiting"
          ? "thinking"
          : "idle";
  const statusPresentation = describeAgentLiveStatus(visualState, runtimeSummary);
  const fallbackPreview =
    stripMarkdownPreview(runtimeSummary?.latestMessagePreview) ||
    stripMarkdownPreview(agent.canonical?.preview) ||
    (agent.canonical?.lastActive ? "常驻对话" : "还没聊过");
  const preview = statusPresentation.liveText ?? fallbackPreview;
  const when = agentActivityText(agent.canonical?.lastActive ?? 0);
  return (
    <div
      ref={rowRef}
      className={sidebar.sessionRow}
      data-active={active ? "true" : undefined}
      data-visual-status={visualState.status}
    >
      <button
        type="button"
        className={s.rosterRowTrigger}
        data-active={active ? "true" : undefined}
        data-visual-status={visualState.status}
        aria-busy={opening ? "true" : undefined}
        onClick={onOpen}
        title={`和 ${agent.label} 的常驻对话`}
      >
        <span className={s.rosterAvatar}>
          <AgentAvatar
            agent={agent}
            size={24}
            tier="interactive"
            state={blobState}
            trackRef={rowRef}
          />
        </span>
        <div className={sidebar.rowMain}>
          <div className={sidebar.ttl}>
            <span className={sidebar.ttlText}>{agent.label}</span>
          </div>
          <div className={sidebar.meta}>
            {statusPresentation.showDot ? (
              <span
                className={s.rosterStatusDot}
                data-status={visualState.status}
                role="img"
                aria-label={statusPresentation.tooltip}
                title={statusPresentation.tooltip}
              />
            ) : null}
            <span
              className={s.rosterPreview}
              data-status-tone={statusPresentation.liveText ? visualState.status : undefined}
            >
              {preview}
            </span>
            {when ? <span className={s.rosterWhen}>{when}</span> : null}
          </div>
        </div>
      </button>
      <Popover.Root open={menuOpen} onOpenChange={setMenuOpen}>
        <Popover.Trigger asChild>
          <button
            type="button"
            className={sidebar.rowMore}
            aria-label={`${agent.label} 的操作`}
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
  const summaryBySession = useAtomValue(chatSessionSummaryMapAtom);
  const subagentsBySession = useAtomValue(subagentsBySessionAtom);
  const cliDelegationsBySession = useAtomValue(cliDelegationsBySessionAtom);
  const visualInput = useMemo(
    () => ({ summaryBySession, subagentsBySession, cliDelegationsBySession }),
    [cliDelegationsBySession, subagentsBySession, summaryBySession],
  );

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
          liveStatus={resolveAgentLiveStatus(agent, visualInput)}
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
