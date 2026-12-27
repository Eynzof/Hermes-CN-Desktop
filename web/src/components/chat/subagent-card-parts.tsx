import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AiMemoryIcon,
  AiSkillsIcon,
  AiTerminalIcon,
  AiToolsIcon,
  ChatCopyIcon,
  ChatEditIcon,
  ChatSearchIcon,
  CtrlSwapIcon,
  DocChecklistIcon,
  DocHtmlIcon,
  DocMarkdownIcon,
  ModelBrandIcon,
  NavAgentIcon,
  SysActivityIcon,
  SysFailIcon,
  SysSuccessIcon,
  SysWarnIcon,
} from "@hermes/icons";
import { LoadingIndicator } from "@hermes/shared-ui";
import { Collapsible, CollapsibleChevron, prefersReducedMotion } from "@/components/ui/collapsible";
import { CopyButton } from "@/components/ui/copy-button";
import { MarkdownText } from "@/components/chat/markdown-renderer";
import { formatTokens } from "@/lib/format";
import type { CliDelegationEntry } from "@/stores/cli-delegations";
import type { SubagentStatus, SubagentStreamEntry } from "@/stores/subagents";
import {
  formatSubagentModelName,
  formatSubagentSummary,
  isLongSubagentGoal,
  type SubagentLiveActivity,
  type SubagentTraceCategory,
  type SubagentTraceItem,
} from "./subagent-trace-format";
import s from "./subagent-panel.module.css";

export function SubagentStatusIcon({ status }: { status: SubagentStatus }) {
  if (status === "running" || status === "queued") {
    return (
      <span
        className={s.statusIcon}
        data-tone="run"
        aria-label={status === "queued" ? "排队中" : "运行中"}
      >
        <LoadingIndicator size="sm" />
      </span>
    );
  }
  if (status === "failed" || status === "interrupted") {
    return (
      <SysFailIcon
        className={s.statusIcon}
        data-tone="err"
        size={16}
        aria-label={status === "interrupted" ? "已停止" : "失败"}
      />
    );
  }
  return <SysSuccessIcon className={s.statusIcon} data-tone="ok" size={16} aria-label="已完成" />;
}

export function CliStatusIcon({ status }: { status: CliDelegationEntry["status"] }) {
  if (status === "running") {
    return (
      <span className={s.statusIcon} data-tone="run" aria-label="执行中">
        <LoadingIndicator size="sm" />
      </span>
    );
  }
  if (status === "failed" || status === "killed" || status === "lost") {
    return <SysFailIcon className={s.statusIcon} data-tone="err" size={16} aria-label="失败" />;
  }
  if (status === "detached") {
    return <AiTerminalIcon className={s.statusIcon} data-tone="muted" size={16} aria-label="后台运行" />;
  }
  return <SysSuccessIcon className={s.statusIcon} data-tone="ok" size={16} aria-label="已完成" />;
}

function TraceCategoryIcon({
  category,
  isError,
}: {
  category: SubagentTraceCategory;
  isError?: boolean;
}) {
  if (isError) return <SysFailIcon size={12} aria-hidden />;
  switch (category) {
    case "batch":
      return <CtrlSwapIcon size={12} aria-hidden />;
    case "read":
      return <DocMarkdownIcon size={12} aria-hidden />;
    case "edit":
      return <ChatEditIcon size={12} aria-hidden />;
    case "terminal":
      return <AiTerminalIcon size={12} aria-hidden />;
    case "search":
      return <ChatSearchIcon size={12} aria-hidden />;
    case "web":
    case "browser":
      return <DocHtmlIcon size={12} aria-hidden />;
    case "memory":
      return <AiMemoryIcon size={12} aria-hidden />;
    case "skill":
      return <AiSkillsIcon size={12} aria-hidden />;
    case "todo":
      return <DocChecklistIcon size={12} aria-hidden />;
    case "agent":
      return <NavAgentIcon size={12} aria-hidden />;
    case "progress":
      return <SysActivityIcon size={12} aria-hidden />;
    default:
      return <AiToolsIcon size={12} aria-hidden />;
  }
}

export function SubagentCardHeader({
  statusIcon,
  goal,
  model,
  brandHint,
  fallbackModelLabel,
  metaItems,
  durationLabel,
  running,
  open,
  expandable = true,
  collapseLabel,
  onToggleOpen,
}: {
  statusIcon: ReactNode;
  goal: string;
  model?: string;
  brandHint?: string;
  fallbackModelLabel?: string;
  metaItems: string[];
  durationLabel: string;
  running: boolean;
  open: boolean;
  expandable?: boolean;
  collapseLabel: string;
  onToggleOpen: () => void;
}) {
  const [goalExpanded, setGoalExpanded] = useState(false);
  const goalWrapRef = useRef<HTMLDivElement>(null);
  const goalPrevHeightRef = useRef<number | null>(null);
  const longGoal = useMemo(() => isLongSubagentGoal(goal), [goal]);
  const shortModel = formatSubagentModelName(model);
  const leadLabel = shortModel || fallbackModelLabel || "";
  const iconModel = model || brandHint;

  const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;
  useIsoLayoutEffect(() => {
    const el = goalWrapRef.current;
    const fromHeight = goalPrevHeightRef.current;
    goalPrevHeightRef.current = null;
    if (!el || fromHeight === null || prefersReducedMotion()) return;
    const toHeight = el.scrollHeight;
    if (toHeight <= 0 || Math.abs(toHeight - fromHeight) < 1) return;

    el.style.height = `${fromHeight}px`;
    void el.offsetHeight;
    let done = false;
    const clear = () => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      el.removeEventListener("transitionend", onEnd);
      el.style.height = "";
    };
    const onEnd = (event: TransitionEvent) => {
      if (event.target === el && event.propertyName === "height") clear();
    };
    el.addEventListener("transitionend", onEnd);
    const rafId = window.requestAnimationFrame(() => {
      el.style.height = `${toHeight}px`;
    });
    const timer = window.setTimeout(clear, 120);
    return () => {
      done = true;
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timer);
      el.removeEventListener("transitionend", onEnd);
      el.style.height = "";
    };
  }, [goalExpanded]);

  const handleGoalClick = () => {
    if (!expandable) return;
    if (typeof window !== "undefined" && window.getSelection()?.toString()) return;
    onToggleOpen();
  };

  return (
    <div className={s.cardHeadWrap}>
      <div className={s.cardHead}>
        <span className={s.statusIconWrap}>{statusIcon}</span>

        <div className={s.headMain}>
          <div className={s.goalBlock}>
            <div ref={goalWrapRef} className={s.goalViewport}>
              <span
                className={s.goal}
                data-clamped={longGoal && !goalExpanded ? "true" : undefined}
                data-interactive={expandable ? "true" : undefined}
                title={longGoal && !goalExpanded ? goal : undefined}
                onClick={handleGoalClick}
              >
                {goal}
              </span>
            </div>
            {longGoal ? (
              <button
                type="button"
                className={s.goalToggle}
                aria-expanded={goalExpanded}
                onClick={(event) => {
                  event.stopPropagation();
                  const height = goalWrapRef.current?.getBoundingClientRect().height;
                  goalPrevHeightRef.current = height && height > 0 ? height : null;
                  setGoalExpanded((value) => !value);
                }}
              >
                <CollapsibleChevron open={goalExpanded} size={12} speed="fast" />
                <span>{goalExpanded ? "收起" : "展开目标"}</span>
              </button>
            ) : null}
          </div>
        </div>

        <div className={s.headRight}>
          {durationLabel ? (
            <span className={s.timer} data-running={running ? "true" : undefined}>
              {durationLabel}
            </span>
          ) : null}
          {expandable ? (
            <button
              type="button"
              className={s.collapseBtn}
              aria-expanded={open}
              aria-label={collapseLabel}
              onClick={onToggleOpen}
            >
              <CollapsibleChevron open={open} size={12} speed="fast" />
            </button>
          ) : null}
        </div>
      </div>

      {leadLabel || metaItems.length > 0 ? (
        <div className={s.metaRow}>
          {leadLabel ? (
            <span className={s.metaModel} title={model || leadLabel}>
              <ModelBrandIcon model={iconModel} size={12} className={s.modelBrandIcon} />
              <span className={s.metaModelName}>{leadLabel}</span>
            </span>
          ) : null}
          {metaItems.map((item, idx) => (
            <span
              key={`${item}-${idx}`}
              className={idx === metaItems.length - 1 ? s.metaPartShrink : s.metaPart}
            >
              {leadLabel || idx > 0 ? <span className={s.metaSep}>·</span> : null}
              <span>{item}</span>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function SubagentLiveStatus({ live }: { live: SubagentLiveActivity }) {
  return (
    <div className={s.liveRow} data-testid="subagent-live-status">
      <span className={s.liveSpin} aria-hidden>
        <LoadingIndicator size="xs" />
      </span>
      <span className={s.liveText} title={live.text}>
        {live.text}
      </span>
    </div>
  );
}

export function SubagentTraceToggle({
  open,
  label,
  onToggle,
}: {
  open: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className={s.traceToggleBtn}
      aria-expanded={open}
      data-testid="subagent-trace-toggle"
      onClick={onToggle}
    >
      <CollapsibleChevron open={open} size={12} speed="fast" />
      <span className={s.traceToggleLabel}>{label}</span>
    </button>
  );
}

export function SubagentTraceList({
  items,
  expanded,
}: {
  items: readonly SubagentTraceItem[];
  expanded: boolean;
}) {
  if (items.length === 0) return null;

  return (
    <Collapsible open={expanded} speed="fast">
      <div className={s.traceRail} data-testid="subagent-trace-list">
        {items.map((item) => (
          <div
            key={item.id}
            className={s.traceRow}
            data-category={item.category}
            data-error={item.isError ? "true" : undefined}
          >
            <span className={s.traceIcon}>
              <TraceCategoryIcon category={item.category} isError={item.isError} />
            </span>
            <span className={s.traceVerb}>{item.verb}</span>
            {item.category === "batch" && item.detail ? (
              <span className={s.metaSep} aria-hidden>
                ·
              </span>
            ) : null}
            {item.detail ? (
              <span
                className={s.traceDetail}
                data-prose={item.category === "progress" ? "true" : undefined}
                title={item.detail}
              >
                {item.detail}
              </span>
            ) : null}
            {item.repeatCount > 1 ? <span className={s.traceRepeat}>×{item.repeatCount}</span> : null}
          </div>
        ))}
      </div>
    </Collapsible>
  );
}

export function SubagentSummaryBlock({ entry }: { entry: SubagentStreamEntry }) {
  const formattedText = useMemo(() => formatSubagentSummary(entry.text), [entry.text]);
  if (!formattedText) return null;

  return (
    <div className={s.summaryBlock} data-error={entry.isError ? "true" : undefined}>
      {entry.isError ? (
        <SysFailIcon className={s.summaryBlockIcon} size={12} aria-hidden />
      ) : (
        <SysSuccessIcon className={s.summaryBlockIcon} size={12} aria-hidden />
      )}
      <div className={s.summaryBlockBody}>
        <MarkdownText text={formattedText} />
      </div>
    </div>
  );
}

export function cliTokenTotal(entry: Pick<CliDelegationEntry, "result">): number {
  const result = entry.result;
  if (!result) return 0;
  if (result.totalTokens !== undefined) return result.totalTokens;
  return (
    (result.inputTokens ?? 0) +
    (result.outputTokens ?? 0) +
    (result.cacheCreationInputTokens ?? 0) +
    (result.cacheReadInputTokens ?? 0)
  );
}

function CliDetailRow({
  label,
  value,
  placeholder,
}: {
  label: string;
  value?: string;
  placeholder: string;
}) {
  const content: ReactNode = (
    <>
      <span className={s.cliDetailLabel}>{label}</span>
      <span className={s.cliDetailValue}>{value ?? placeholder}</span>
    </>
  );

  if (!value) {
    return (
      <span className={s.cliDetailRow} data-cli-detail-row={label} data-copyable="false">
        {content}
      </span>
    );
  }

  return (
    <CopyButton
      className={s.cliDetailRow}
      text={value}
      showStatusIcon={false}
      copiedLabel={
        <>
          <span className={s.cliDetailLabel}>{label}</span>
          <span className={s.cliDetailValue}>已复制</span>
          <SysSuccessIcon className={s.cliDetailAction} size={12} aria-hidden />
        </>
      }
      errorLabel={
        <>
          <span className={s.cliDetailLabel}>{label}</span>
          <span className={s.cliDetailValue}>复制失败</span>
          <SysWarnIcon className={s.cliDetailAction} size={12} aria-hidden />
        </>
      }
      title={`点击复制${label}：${value}`}
      aria-label={`复制${label}：${value}`}
      data-cli-detail-row={label}
      data-copyable="true"
    >
      {content}
      <ChatCopyIcon className={s.cliDetailAction} size={12} aria-hidden />
    </CopyButton>
  );
}

/** Codex / Claude Code 委派详情：固定三行，长值单行省略，可用整行复制。 */
export function CliDelegationDetails({
  entry,
  running,
}: {
  entry: CliDelegationEntry;
  running: boolean;
}) {
  const tokens = cliTokenTotal(entry);
  const sessionId = entry.result?.sessionId;
  const workdir = entry.result?.workdir ?? entry.workdir ?? undefined;
  const tokenLabel = tokens > 0 ? formatTokens(tokens) : undefined;

  return (
    <div className={s.cliDetailList}>
      <CliDetailRow label="会话 ID" value={sessionId} placeholder={running ? "获取中" : "未提供"} />
      <CliDetailRow label="目录" value={workdir} placeholder={running ? "获取中" : "未提供"} />
      <CliDetailRow label="Token" value={tokenLabel} placeholder={running ? "统计中" : "未提供"} />
    </div>
  );
}
