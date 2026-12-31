import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  AiMemoryIcon,
  AiReasoningIcon,
  AiSkillsIcon,
  AiTerminalIcon,
  AiToolsIcon,
  ChatEditIcon,
  ChatExpandIcon,
  ChatSearchIcon,
  CtrlChevronRightIcon,
  DocChecklistIcon,
  DocHtmlIcon,
  DocMarkdownIcon,
  NavAgentIcon,
} from "@hermes/icons";
import { Collapsible, type CollapsibleMode } from "@/components/ui/collapsible";
import { CopyButton } from "@/components/ui/copy-button";
import { useThinkingHeadline } from "@/lib/thinking-headline";
import { truncateMiddle } from "@/lib/truncate-middle";
import type { ChatToolItem } from "./chat-types";
import { groupConsecutiveTools, groupElapsedMs } from "./group-tools";
import { InlineDelegateCard } from "./inline-delegate-card";
import { isDelegateSpawnTool } from "./inline-delegate-join";
import { MessageImage } from "./message-image";
import { useSubagentChat } from "./subagent-panel";
import { summarizeToolActivity } from "./tool-activity";
import {
  formatToolCallDetail,
  formatToolRowSummary,
  toolSemanticMeta,
  type ToolDetailBlock,
  type ToolSemanticKind,
} from "./tool-detail";
import { ToolDiffStatsBadge, ToolDiffView } from "./tool-diff-view";
import { ToolReaderDialog } from "./tool-reader-dialog";
import { useSteadyActivity } from "./use-steady-activity";
import s from "./tool-trace.module.css";

const MAX_COLLAPSED_ERRORS = 3;
const LONG_OUTPUT_LINE_LIMIT = 14;
const LONG_OUTPUT_CHAR_LIMIT = 1200;
const DETAIL_COLLAPSED_HEIGHT_PX = 240;

/** 折叠摘要里的一项：工具调用或中间推理，按出现顺序展开。 */
export type ActivityEntry =
  | { kind: "tool"; tool: ChatToolItem }
  | { kind: "reasoning"; text: string; streaming: boolean };

export function formatToolElapsed(ms: number | undefined): string | null {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return null;
  if (ms < 100) return "<0.1s";
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;

  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

function ToolCategoryIcon({ kind }: { kind: ToolSemanticKind }) {
  switch (kind) {
    case "terminal":
      return <AiTerminalIcon size={12} aria-hidden="true" />;
    case "read":
      return <DocMarkdownIcon size={12} aria-hidden="true" />;
    case "edit":
      return <ChatEditIcon size={12} aria-hidden="true" />;
    case "search":
      return <ChatSearchIcon size={12} aria-hidden="true" />;
    case "memory":
      return <AiMemoryIcon size={12} aria-hidden="true" />;
    case "web":
    case "browser":
      return <DocHtmlIcon size={12} aria-hidden="true" />;
    case "skill":
      return <AiSkillsIcon size={12} aria-hidden="true" />;
    case "todo":
      return <DocChecklistIcon size={12} aria-hidden="true" />;
    case "agent":
      return <NavAgentIcon size={12} aria-hidden="true" />;
    default:
      return <AiToolsIcon size={12} aria-hidden="true" />;
  }
}

export interface SmoothCollapseProps {
  open: boolean;
  mode?: CollapsibleMode;
  collapsedHeightPx?: number;
  progressTargetRef?: RefObject<HTMLElement | null>;
  anchorRef?: RefObject<HTMLElement | null>;
  className?: string;
  innerClassName?: string;
  children: ReactNode;
}

export function SmoothCollapse({
  open,
  mode = "reveal",
  collapsedHeightPx,
  progressTargetRef,
  anchorRef,
  className,
  innerClassName,
  children,
}: SmoothCollapseProps) {
  return (
    <Collapsible
      open={open}
      speed="fast"
      mode={mode}
      collapsedHeightPx={collapsedHeightPx}
      progressTargetRef={progressTargetRef}
      anchorRef={anchorRef}
      className={className}
      innerClassName={innerClassName}
    >
      {children}
    </Collapsible>
  );
}

/** 轻量思考过程：默认收起为 1 行 `--h-text-3`，展示零成本规则打分提炼的智能标题。 */
export function ReasoningBlock({
  text,
  streaming,
  className,
}: {
  text: string;
  streaming?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const headline = useThinkingHeadline(text, Boolean(streaming));

  return (
    <div ref={rootRef} className={className ? `${s.reasoning} ${className}` : s.reasoning}>
      <button
        ref={triggerRef}
        type="button"
        className={s.reasoningSummary}
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        data-open={open}
      >
        <CtrlChevronRightIcon className={s.chevron} size={12} aria-hidden="true" />
        <AiReasoningIcon className={s.reasoningIcon} size={12} aria-hidden="true" />
        <span className={s.reasoningTitle}>{streaming ? "正在思考" : "思考"}</span>
        {headline ? (
          <>
            <span className={s.sep} aria-hidden="true">·</span>
            <span className={s.reasoningPreview} title={headline}>{headline}</span>
          </>
        ) : null}
      </button>
      <SmoothCollapse open={open} progressTargetRef={rootRef} anchorRef={triggerRef}>
        <div className={s.reasoningBody}>{text}</div>
      </SmoothCollapse>
    </div>
  );
}

function DetailCodeSection({
  block,
  contextLabel,
  statusDot,
}: {
  block: ToolDetailBlock;
  contextLabel?: string;
  statusDot?: "running" | "error";
}) {
  const [expanded, setExpanded] = useState(false);
  const [readerOpen, setReaderOpen] = useState(false);
  const sectionRef = useRef<HTMLDivElement>(null);
  const expandTriggerRef = useRef<HTMLButtonElement>(null);
  const lineCount = useMemo(() => block.text.split("\n").length, [block.text]);
  const isDiff = block.kind === "diff" && Boolean(block.diffLines?.length);
  const isLong = lineCount > LONG_OUTPUT_LINE_LIMIT || block.text.length > LONG_OUTPUT_CHAR_LIMIT;
  const readerTitle = contextLabel ? `${block.label} · ${contextLabel}` : block.label;

  const contentNode = isDiff ? (
    <ToolDiffView lines={block.diffLines!} unclamped={isLong || expanded} />
  ) : (
    <pre
      className={s.detailPre}
      data-mono={block.mono === false ? "false" : "true"}
      data-error={block.isError ? "true" : undefined}
      data-long={isLong ? "true" : undefined}
      data-expanded={expanded ? "true" : undefined}
    >
      {block.text}
    </pre>
  );

  return (
    <div ref={sectionRef} className={s.detailSection}>
      <div className={s.detailHead}>
        <span className={s.detailHeadLead}>
          {statusDot ? <span className={s.statusMicroDot} data-status={statusDot} /> : null}
          {contextLabel ? (
            <span className={s.detailHeadContext} title={contextLabel}>
              {truncateMiddle(contextLabel, 48)}
            </span>
          ) : (
            <span className={s.detailHeadLabel}>{block.label}</span>
          )}
          {isDiff && block.diffStats ? <ToolDiffStatsBadge stats={block.diffStats} /> : null}
        </span>
        <span className={s.detailHeadActions}>
          {isLong ? (
            <button
              ref={expandTriggerRef}
              type="button"
              className={s.detailExpand}
              aria-expanded={expanded}
              data-open={expanded}
              onClick={() => setExpanded((value) => !value)}
            >
              <span>
                {expanded
                  ? "收起输出"
                  : lineCount > LONG_OUTPUT_LINE_LIMIT
                    ? `展开全部（共 ${lineCount} 行）`
                    : `展开全部（共 ${block.text.length} 字符）`}
              </span>
              <CtrlChevronRightIcon className={s.chevron} size={12} aria-hidden="true" />
            </button>
          ) : null}
          <button
            type="button"
            className={s.detailReaderBtn}
            data-testid="tool-detail-reader-btn"
            aria-label="放大查看"
            title="放大查看"
            onClick={() => setReaderOpen(true)}
          >
            <ChatExpandIcon size={12} aria-hidden="true" />
          </button>
          {block.copyText ? (
            <CopyButton
              text={block.copyText}
              className={s.detailCopy}
              showStatusIcon={false}
              copiedLabel="已复制"
            >
              复制
            </CopyButton>
          ) : null}
        </span>
      </div>
      {isLong ? (
        <SmoothCollapse
          open={expanded}
          collapsedHeightPx={DETAIL_COLLAPSED_HEIGHT_PX}
          progressTargetRef={sectionRef}
          anchorRef={expandTriggerRef}
        >
          {contentNode}
        </SmoothCollapse>
      ) : (
        contentNode
      )}
      {readerOpen ? (
        <ToolReaderDialog
          open={readerOpen}
          onOpenChange={setReaderOpen}
          title={readerTitle}
          block={block}
        />
      ) : null}
    </div>
  );
}

function ToolRow({ tool }: { tool: ChatToolItem }) {
  if (isDelegateSpawnTool(tool)) {
    return <InlineDelegateCard tool={tool} />;
  }
  return <StandardToolRow tool={tool} />;
}

function StandardToolRow({ tool }: { tool: ChatToolItem }) {
  const subagentChat = useSubagentChat();
  const [open, setOpen] = useState(tool.status === "error");
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [elapsed, setElapsed] = useState(() =>
    tool.status === "running" ? Math.max(0, Date.now() - tool.startedAt) : 0,
  );

  useEffect(() => {
    if (tool.status === "error") setOpen(true);
  }, [tool.status]);

  useEffect(() => {
    if (tool.status !== "running") return;
    setElapsed(Math.max(0, Date.now() - tool.startedAt));
    const timer = window.setInterval(() => {
      setElapsed(Date.now() - tool.startedAt);
    }, 500);
    return () => window.clearInterval(timer);
  }, [tool.startedAt, tool.status]);

  const semantic = useMemo(() => toolSemanticMeta(tool.name), [tool.name]);
  const rowSummary = useMemo(() => formatToolRowSummary(tool), [tool]);
  const detail = useMemo(() => formatToolCallDetail(tool), [tool]);
  const elapsedLabel = formatToolElapsed(
    tool.status === "running"
      ? elapsed
      : tool.completedAt
        ? Math.max(0, tool.completedAt - tool.startedAt)
        : undefined,
  );
  const hasImages = Boolean(tool.images?.length);
  const statusDot =
    tool.status === "running" || tool.status === "error" ? tool.status : undefined;
  const showSubagentEntry = semantic.kind === "agent" && Boolean(subagentChat);

  return (
    <div
      ref={rootRef}
      className={s.toolItem}
      data-status={tool.status}
      data-expanded={open ? "true" : undefined}
    >
      <div className={s.toolRowLine}>
        <button
          ref={triggerRef}
          type="button"
          className={s.toolRow}
          onClick={() => setOpen((value) => !value)}
          disabled={!detail.hasDetail}
          aria-expanded={detail.hasDetail ? open : undefined}
          data-open={open}
        >
          {detail.hasDetail ? (
            <CtrlChevronRightIcon className={s.chevron} size={12} aria-hidden="true" />
          ) : (
            <span className={s.chevronSpacer} aria-hidden="true" />
          )}
          <span className={s.toolIconWrap} data-status={tool.status}>
            {statusDot ? (
              <span className={s.statusMicroDot} data-status={statusDot} />
            ) : (
              <ToolCategoryIcon kind={semantic.kind} />
            )}
          </span>
          <span className={s.toolAction}>{semantic.label}</span>
          {rowSummary ? (
            <>
              <span className={s.sep} aria-hidden="true">·</span>
              <span className={s.toolSummaryText} title={rowSummary}>
                {truncateMiddle(rowSummary, 84)}
              </span>
            </>
          ) : null}
          {elapsedLabel ? <span className={s.elapsed}>{elapsedLabel}</span> : null}
        </button>
        {showSubagentEntry ? (
          <button
            type="button"
            className={s.subagentJumpBtn}
            onClick={() => subagentChat?.openSubagentPanel()}
            title="打开右侧子 Agent 标签查看实时进展"
          >
            <NavAgentIcon size={12} aria-hidden="true" />
            <span>查看子 Agent</span>
          </button>
        ) : null}
      </div>

      {detail.hasDetail ? (
        <SmoothCollapse open={open} progressTargetRef={rootRef} anchorRef={triggerRef}>
          <div className={s.detailCard} data-error={tool.status === "error" || Boolean(detail.errorMessage) ? "true" : undefined}>
            {detail.meta.length > 0 ? (
              <div className={s.detailMeta}>
                {detail.meta.map((item, idx) => (
                  <span key={`${item.label}-${idx}`} className={s.detailMetaItem}>
                    <span className={s.detailMetaLabel}>{item.label}</span>
                    <span className={s.detailMetaValue}>{item.value}</span>
                  </span>
                ))}
              </div>
            ) : null}
            {hasImages ? (
              <div className={s.detailImages}>
                {tool.images!.map((image, index) => (
                  <MessageImage
                    key={`${image.url ?? image.name ?? image.alt ?? "image"}-${index}`}
                    image={image}
                  />
                ))}
              </div>
            ) : null}
            {detail.input ? (
              <DetailCodeSection
                block={detail.input}
                contextLabel={detail.contextLabel}
                statusDot={statusDot}
              />
            ) : null}
            {detail.output ? <DetailCodeSection block={detail.output} /> : null}
            {detail.errorMessage ? (
              <div className={s.detailErrorBar} role="alert">
                {detail.errorMessage}
              </div>
            ) : null}
          </div>
        </SmoothCollapse>
      ) : null}
    </div>
  );
}

function ToolGroupRow({ tools }: { tools: ChatToolItem[] }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const head = tools[0]!;
  const semantic = useMemo(() => toolSemanticMeta(head.name), [head.name]);
  const rowSummary = useMemo(() => formatToolRowSummary(head), [head]);
  const elapsedLabel = formatToolElapsed(groupElapsedMs(tools));

  return (
    <div
      ref={rootRef}
      className={s.toolItem}
      data-status="done"
      data-expanded={open ? "true" : undefined}
    >
      <button
        ref={triggerRef}
        type="button"
        className={s.toolRow}
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        data-open={open}
      >
        <CtrlChevronRightIcon className={s.chevron} size={12} aria-hidden="true" />
        <span className={s.toolIconWrap} data-status="done">
          <ToolCategoryIcon kind={semantic.kind} />
        </span>
        <span className={s.toolAction}>{semantic.label}</span>
        {rowSummary ? (
          <>
            <span className={s.sep} aria-hidden="true">·</span>
            <span className={s.toolSummaryText} title={rowSummary}>
              {truncateMiddle(rowSummary, 84)}
            </span>
          </>
        ) : null}
        <span className={s.toolCount}>×{tools.length}</span>
        {elapsedLabel ? <span className={s.elapsed}>{elapsedLabel}</span> : null}
      </button>
      <SmoothCollapse open={open} progressTargetRef={rootRef} anchorRef={triggerRef}>
        <div className={s.toolGroupBody}>
          {tools.map((tool, index) => (
            <ToolRow key={`${tool.tool_id}-${index}`} tool={tool} />
          ))}
        </div>
      </SmoothCollapse>
    </div>
  );
}

function ActivityDetails({ entries }: { entries: ActivityEntry[] }) {
  const nodes: ReactNode[] = [];
  let run: ChatToolItem[] = [];
  const flush = (key: string) => {
    if (run.length === 0) return;
    groupConsecutiveTools(run).forEach((entry, index) => {
      nodes.push(
        entry.kind === "group" ? (
          <ToolGroupRow key={`${key}-${entry.key}`} tools={entry.tools} />
        ) : (
          <ToolRow key={`${key}-${entry.tool.tool_id}-${index}`} tool={entry.tool} />
        ),
      );
    });
    run = [];
  };
  entries.forEach((entry, index) => {
    if (entry.kind === "tool") {
      run.push(entry.tool);
      return;
    }
    flush(`tools-${index}`);
    nodes.push(
      <ReasoningBlock
        key={`reasoning-${index}`}
        text={entry.text}
        streaming={entry.streaming}
      />,
    );
  });
  flush("tools-last");
  return <div className={s.activityDetails}>{nodes}</div>;
}

/**
 * 一段连续的「技术细节」（工具调用 + 中间推理）折叠成安静的一行摘要，点开才看
 * 明细。默认只露出摘要；失败的工具即使折叠也逐条显示错误，不会被藏起来。
 */
function ToolActivityGroup({ entries }: { entries: ActivityEntry[] }) {
  const subagentChat = useSubagentChat();
  const tools = useMemo(
    () => entries.flatMap((entry) => (entry.kind === "tool" ? [entry.tool] : [])),
    [entries],
  );
  const hasAgentTool = useMemo(
    () => tools.some((tool) => toolSemanticMeta(tool.name).kind === "agent"),
    [tools],
  );
  const hasRunning = tools.some((tool) => tool.status === "running");
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!hasRunning) return;
    setNow(Date.now());
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 500);
    return () => window.clearInterval(timer);
  }, [hasRunning]);

  const summary = useMemo(() => summarizeToolActivity(tools, now), [now, tools]);
  const steadyStep = useSteadyActivity(summary.activeStep ?? null, summary.status === "running");
  const displayLabel = summary.status === "running" ? (steadyStep?.label ?? summary.label) : summary.label;
  const displayMeta = summary.status === "running" ? (steadyStep?.meta ?? summary.meta) : summary.meta;
  const elapsedLabel = formatToolElapsed(summary.elapsedMs);
  const shownErrors = summary.errors.slice(0, MAX_COLLAPSED_ERRORS);
  const hiddenErrorCount = summary.errors.length - shownErrors.length;
  const showDot = summary.status === "running" || summary.status === "error";

  return (
    <div ref={rootRef} className={s.activity} data-status={summary.status}>
      <div className={s.activityHeader}>
        <button
          ref={triggerRef}
          type="button"
          className={s.activitySummary}
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          data-open={open}
        >
          <CtrlChevronRightIcon
            className={s.chevron}
            size={12}
            aria-hidden="true"
          />
          {showDot ? <span className={s.statusMicroDot} data-status={summary.status} /> : null}
          <span className={s.activityLabel}>{displayLabel}</span>
          {displayMeta ? (
            <>
              <span className={s.sep} aria-hidden="true">·</span>
              <span className={s.activityMeta}>{displayMeta}</span>
            </>
          ) : null}
          {elapsedLabel ? (
            <>
              <span className={s.sep} aria-hidden="true">·</span>
              <span className={s.elapsed}>{elapsedLabel}</span>
            </>
          ) : null}
        </button>
        {hasAgentTool && subagentChat ? (
          <button
            type="button"
            className={s.subagentJumpBtn}
            onClick={subagentChat.openSubagentPanel}
            title="打开右侧子 Agent 标签查看实时进展"
          >
            <NavAgentIcon size={12} aria-hidden="true" />
            <span>查看子 Agent</span>
          </button>
        ) : null}
      </div>
      {shownErrors.length > 0 ? (
        <SmoothCollapse open={!open}>
          <div className={s.activityErrors} role="alert">
            {shownErrors.map((item, index) => (
              <div key={index} className={s.activityError}>
                <span className={s.activityErrorName}>{item.name}</span>
                {item.error}
              </div>
            ))}
            {hiddenErrorCount > 0 ? (
              <div className={s.activityError}>{`另有 ${hiddenErrorCount} 个失败，展开查看`}</div>
            ) : null}
          </div>
        </SmoothCollapse>
      ) : null}
      <SmoothCollapse open={open} progressTargetRef={rootRef} anchorRef={triggerRef}>
        <ActivityDetails entries={entries} />
      </SmoothCollapse>
    </div>
  );
}

export function ToolActivity({ entries }: { entries: ActivityEntry[] }) {
  const hasDelegateSpawn = useMemo(
    () => entries.some((entry) => entry.kind === "tool" && isDelegateSpawnTool(entry.tool)),
    [entries],
  );
  if (!hasDelegateSpawn) {
    return <ToolActivityGroup entries={entries} />;
  }

  const parts: ReactNode[] = [];
  let pending: ActivityEntry[] = [];
  const flushPending = (key: string) => {
    if (pending.length === 0) return;
    const slice = pending;
    pending = [];
    if (slice.some((entry) => entry.kind === "tool")) {
      parts.push(<ToolActivityGroup key={key} entries={slice} />);
      return;
    }
    slice.forEach((entry, offset) => {
      if (entry.kind !== "reasoning") return;
      parts.push(
        <ReasoningBlock
          key={`${key}-reasoning-${offset}`}
          text={entry.text}
          streaming={entry.streaming}
        />,
      );
    });
  };

  entries.forEach((entry, index) => {
    if (entry.kind === "tool" && isDelegateSpawnTool(entry.tool)) {
      flushPending(`before-delegate-${index}`);
      parts.push(
        <InlineDelegateCard
          key={`delegate-${entry.tool.tool_id}-${index}`}
          tool={entry.tool}
        />,
      );
      return;
    }
    pending.push(entry);
  });
  flushPending("after-delegate");

  return <div className={s.toolChain}>{parts}</div>;
}

export function ToolChain({ tools, className }: { tools: ChatToolItem[]; className?: string }) {
  const entries = useMemo<ActivityEntry[]>(
    () => tools.map((tool) => ({ kind: "tool", tool })),
    [tools],
  );
  if (tools.length === 0) return null;
  return (
    <div className={className ? `${s.toolChain} ${className}` : s.toolChain}>
      <ToolActivity entries={entries} />
    </div>
  );
}
