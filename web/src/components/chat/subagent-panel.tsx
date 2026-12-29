import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAtomValue } from "jotai";
import { CtrlChevronLeftIcon, CtrlChevronRightIcon, CtrlCloseIcon, NavAgentIcon } from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import { Collapsible, CollapsibleChevron } from "@/components/ui/collapsible";
import { useSubagentControl } from "@/hooks/use-gateway";
import { humanizeGatewayError } from "@/lib/gateway-result";
import { CLI_AGENT_LABELS } from "@/lib/cli-delegation";
import { formatTokens } from "@/lib/format";
import {
  activeCliDelegationCount,
  cliDelegationsBySessionAtom,
  type CliDelegationEntry,
} from "@/stores/cli-delegations";
import {
  activeSubagentCount,
  buildSubagentTree,
  COMPLETED_SUBAGENT_VISIBLE_LIMIT,
  computeSubagentAggregateTone,
  flattenSubagents,
  isSubagentNodeCompleted,
  subagentAggregateToneBySessionAtom,
  subagentsBySessionAtom,
  triageSubagentRoots,
  type SubagentAggregateTone,
  type SubagentNode,
  type SubagentProgress,
  type SubagentStatus,
  type SubagentStreamEntry,
} from "@/stores/subagents";
import { SwarmModeBar, subagentSwarmStyles } from "./subagent-swarm-bar";
import type { SessionSwarmModeController } from "./use-session-swarm-mode";
import { PanelResizeHandle, usePanelWidth } from "./panel-resize";
import {
  CliDelegationDetails,
  CliStatusIcon,
  cliTokenTotal,
  SubagentCardHeader,
  SubagentLiveStatus,
  SubagentStatusIcon,
  SubagentSummaryBlock,
  SubagentTraceList,
  SubagentTraceToggle,
} from "./subagent-card-parts";
import {
  formatSubagentAge,
  formatSubagentDuration,
  prepareSubagentTrace,
} from "./subagent-trace-format";
import s from "./subagent-panel.module.css";

export { CliDelegationDetails };

// One persistent session id can surface under several gateway-session ids across
// resume/reconnect. The subagent store is keyed by the live event session_id, so
// we probe the candidate ids detail resolves and take the first non-empty hit.
export function useSessionSubagents(candidates: (string | undefined)[]): SubagentProgress[] {
  const bySession = useAtomValue(subagentsBySessionAtom);
  const key = candidates.filter(Boolean).join("|");
  return useMemo(() => {
    for (const id of candidates) {
      if (id && bySession[id]?.length) return bySession[id]!;
    }
    return [];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bySession, key]);
}

/** 同 useSessionSubagents：按候选会话 id 读取外部 CLI 委派（P-047）。 */
export function useSessionCliDelegations(candidates: (string | undefined)[]): CliDelegationEntry[] {
  const bySession = useAtomValue(cliDelegationsBySessionAtom);
  const key = candidates.filter(Boolean).join("|");
  return useMemo(() => {
    for (const id of candidates) {
      if (id && bySession[id]?.length) return bySession[id]!;
    }
    return [];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bySession, key]);
}

/** Highest-severity aggregate tone for the session's subagents via derived Jotai selector. */
export function useSessionSubagentTone(candidates: (string | undefined)[]): SubagentAggregateTone {
  const bySession = useAtomValue(subagentsBySessionAtom);
  const tonesBySession = useAtomValue(subagentAggregateToneBySessionAtom);
  const key = candidates.filter(Boolean).join("|");
  return useMemo(() => {
    for (const id of candidates) {
      if (id && bySession[id]?.length) return tonesBySession[id] ?? "idle";
    }
    return "idle";
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bySession, tonesBySession, key]);
}

export { isSubagentNodeCompleted, triageSubagentRoots };

const AGGREGATE_TONE_LABELS: Record<SubagentAggregateTone, string> = {
  failed: "异常",
  waiting: "等待中",
  running: "运行中",
  idle: "空闲",
};

function SubagentToneBadge({ tone }: { tone: SubagentAggregateTone }) {
  if (tone === "idle") return null;
  return (
    <span className={s.toneBadge} data-testid="subagent-aggregate-tone" data-tone={tone}>
      <span className={s.toneDot} data-tone={tone} aria-hidden="true" />
      <span>{AGGREGATE_TONE_LABELS[tone]}</span>
    </span>
  );
}

export interface SubagentChatContextValue {
  /** Opens the right panel and switches directly to the 子 Agent tab. */
  openSubagentPanel: () => void;
}

export const SubagentChatContext = createContext<SubagentChatContextValue | null>(null);

export function useSubagentChat(): SubagentChatContextValue | null {
  return useContext(SubagentChatContext);
}

const SubagentControlContext = createContext<Pick<
  ReturnType<typeof useSubagentControl>,
  "stop" | "stopAll"
> | null>(null);

function SubagentFooter({
  id,
  showControls,
  leading,
}: {
  id: string;
  showControls: boolean;
  leading?: ReactNode;
}) {
  const controls = useContext(SubagentControlContext);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [stopping, setStopping] = useState(false);
  const canControl = showControls && Boolean(controls);
  if (!leading && !canControl) return null;

  const stop = async () => {
    if (!controls) return;
    setPending(true);
    try {
      const result = await controls.stop(id);
      setNotice(result.found ? "正在停止，等子任务退出…" : "子任务已经结束或离线。");
      setStopping(result.found);
    } catch (error) {
      setNotice(humanizeGatewayError(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <div className={s.controls}>
      <div className={s.controlRow}>
        {leading ? <div className={s.controlLeading}>{leading}</div> : null}
        {canControl ? (
          <div className={s.controlButtons}>
            <Button
              size="xs"
              variant="outline"
              tone="danger"
              disabled={pending || stopping}
              aria-label={stopping ? "正在停止…" : "停止子任务"}
              onClick={() => void stop()}
            >
              {stopping ? "正在停止…" : "停止"}
            </Button>
          </div>
        ) : null}
      </div>
      {canControl && notice ? (
        <p className={s.controlNotice} role="status">
          {notice}
        </p>
      ) : null}
    </div>
  );
}

interface SubagentInspectionControl {
  expandedId: string | null;
  orderedIds: readonly string[];
  onToggle: (id: string) => void;
  onStep: (delta: -1 | 1) => void;
}

function SubagentRow({
  node,
  depth,
  now,
  inspection,
}: {
  node: SubagentNode;
  depth: number;
  now: number;
  inspection?: SubagentInspectionControl;
}) {
  const running = node.status === "running" || node.status === "queued";
  const [localOpen, setLocalOpen] = useState(false);
  const controlled = depth === 0 && Boolean(inspection);
  const open = controlled ? inspection!.expandedId === node.id : localOpen;
  const siblingIndex = controlled ? inspection!.orderedIds.indexOf(node.id) : -1;
  const siblingTotal = controlled ? inspection!.orderedIds.length : 0;
  const showStepper = open && siblingIndex >= 0 && siblingTotal > 1;

  const durationSeconds =
    typeof node.durationSeconds === "number"
      ? Math.max(0, Math.round(node.durationSeconds))
      : Math.max(0, Math.round((now - node.startedAt) / 1000));
  const durationLabel = formatSubagentDuration(durationSeconds) || (running ? "0s" : "");

  const tokens = (node.inputTokens ?? 0) + (node.outputTokens ?? 0);
  const metaItems = [
    node.toolCount ? `${node.toolCount} 次调用` : tokens ? `${formatTokens(tokens)} tok` : "",
    formatSubagentAge(node.updatedAt, now),
  ].filter(Boolean);

  const trace = useMemo(
    () => prepareSubagentTrace(node.stream, node.status, node.currentTool),
    [node.stream, node.status, node.currentTool],
  );
  const lastSummary =
    trace.summaries.at(-1) ??
    (!running && node.summary
      ? {
          at: node.updatedAt,
          kind: "summary" as const,
          text: node.summary,
          isError: node.status === "failed",
        }
      : undefined);
  const fileLines = [
    ...node.filesWritten.map((p) => `+ ${p}`),
    ...node.filesRead.map((p) => `· ${p}`),
  ];

  const hasTraceItems = trace.items.length > 0;
  const hasFiles = fileLines.length > 0;
  const expandable = hasTraceItems || hasFiles || siblingTotal > 1;
  const displayToolCount =
    node.toolCount && node.toolCount > 0 ? node.toolCount : trace.items.length;
  const toggleLabel = hasTraceItems
    ? open
      ? "收起工具调用"
      : `查看 ${displayToolCount} 次工具调用`
    : hasFiles
      ? open
        ? "收起涉及文件"
        : `查看涉及文件（${fileLines.length}）`
      : open
        ? "收起详情"
        : "展开查看";
  const toggleOpen = () => {
    if (controlled) inspection!.onToggle(node.id);
    else setLocalOpen((value) => !value);
  };
  const showControls = node.status === "running" && !node.id.startsWith("delegate-tool:");

  return (
    <article
      className={depth > 0 ? `${s.card} ${s.cardNested}` : s.card}
      data-subagent-id={node.id}
      data-status={node.status}
      data-running={running ? "true" : undefined}
      data-expanded={open ? "true" : undefined}
    >
      <SubagentCardHeader
        statusIcon={<SubagentStatusIcon status={node.status} />}
        goal={node.goal} model={node.model} metaItems={metaItems} durationLabel={durationLabel}
        running={running} open={open} expandable={expandable}
        collapseLabel={open ? "收起工具调用明细" : "展开工具调用明细"} onToggleOpen={toggleOpen}
      />
      {showStepper ? (
        <div className={s.stepperBar} data-testid="subagent-sibling-stepper">
          <button type="button" className={s.stepperBtn} disabled={siblingIndex <= 0} onClick={() => inspection!.onStep(-1)} aria-label="上一条">
            <CtrlChevronLeftIcon size={12} aria-hidden="true" />
            <span>上一条</span>
          </button>
          <span className={s.stepperCount} data-testid="subagent-sibling-position">{`${siblingIndex + 1} / ${siblingTotal}`}</span>
          <button type="button" className={s.stepperBtn} disabled={siblingIndex >= siblingTotal - 1} onClick={() => inspection!.onStep(1)} aria-label="下一条">
            <span>下一条</span>
            <CtrlChevronRightIcon size={12} aria-hidden="true" />
          </button>
        </div>
      ) : null}
      <SubagentTraceList items={trace.items} expanded={open} />
      {trace.live ? <SubagentLiveStatus live={trace.live} /> : null}
      {lastSummary ? <SubagentSummaryBlock entry={lastSummary} /> : null}
      <Collapsible open={open && hasFiles} speed="fast">
        <div className={s.files}>
          <span className={s.filesLabel}>涉及文件</span>
          {fileLines.slice(0, 6).map((line) => (
            <span className={s.fileLine} key={line} title={line}>{line}</span>
          ))}
          {fileLines.length > 6 ? <span className={s.fileMore}>另有 {fileLines.length - 6} 个文件</span> : null}
        </div>
      </Collapsible>
      <SubagentFooter
        id={node.id} showControls={showControls}
        leading={expandable ? <SubagentTraceToggle open={open} label={toggleLabel} onToggle={toggleOpen} /> : null}
      />
      {node.children.length > 0 ? (
        <div className={s.children}>
          {node.children.map((child) => <SubagentRow key={child.id} node={child} depth={depth + 1} now={now} />)}
        </div>
      ) : null}
    </article>
  );
}

interface RootGroup {
  id: string;
  delegationIndex: number;
  nodes: SubagentNode[];
  taskCount: number;
}

function groupDelegations(roots: readonly SubagentNode[]): RootGroup[] {
  const groups: RootGroup[] = [];
  let n = 0;
  for (const node of roots) {
    const prev = groups.at(-1);
    const prevTail = prev?.nodes.at(-1);
    const closeInTime = prevTail ? Math.abs(node.startedAt - prevTail.startedAt) <= 5_000 : false;
    const sameShape = prev && node.taskCount > 1 && prev.taskCount === node.taskCount;
    const uniqueStep = prev ? !prev.nodes.some((item) => item.taskIndex === node.taskIndex) : false;

    if (prev && sameShape && closeInTime && uniqueStep) {
      prev.nodes.push(node);
      continue;
    }
    if (node.taskCount > 1) {
      n += 1;
      groups.push({ id: `delegation-${n}`, delegationIndex: n, nodes: [node], taskCount: node.taskCount });
      continue;
    }
    groups.push({ id: node.id, delegationIndex: 0, nodes: [node], taskCount: node.taskCount });
  }
  return groups;
}

// ── 外部 CLI 委派（Claude Code / Codex / DeepSeek Harness / Gemini CLI）──

const CLI_AGENT_BRAND_HINTS: Record<CliDelegationEntry["agent"], string> = {
  "claude-code": "claude", codex: "openai", dsh: "deepseek", gemini: "gemini",
};
const CLI_MODE_LABELS: Record<string, string> = {
  print: "单次任务", exec: "执行任务", headless: "执行任务", review: "代码审查", resume: "继续对话", interactive: "交互对话",
};
const CLI_ABNORMAL_STATUS_LABELS: Partial<Record<CliDelegationEntry["status"], string>> = {
  failed: "失败", killed: "已终止", lost: "状态丢失", detached: "已脱离跟踪",
};

function cliStreamEntries(entry: CliDelegationEntry): SubagentStreamEntry[] {
  const out: SubagentStreamEntry[] = [];
  entry.timeline.forEach((event, index) => {
    let text = "";
    let kind: SubagentStreamEntry["kind"] = "progress";
    if (event.kind === "tool_use") {
      kind = "tool";
      text = `${event.toolName ?? "工具"}${event.text ? `("${event.text.slice(0, 96)}")` : ""}`;
    } else if (event.kind === "result") {
      kind = "summary";
      const eventTokens =
        event.totalTokens ??
        ((event.inputTokens ?? 0) + (event.outputTokens ?? 0) + (event.cacheCreationInputTokens ?? 0) + (event.cacheReadInputTokens ?? 0));
      text = [
        event.isError ? "子任务出错" : "子任务完成",
        event.numTurns !== undefined ? `${event.numTurns} 轮` : "",
        eventTokens > 0 ? `${formatTokens(eventTokens)} tok` : "",
      ].filter(Boolean).join(" · ");
    } else if (event.kind === "init") {
      text = ["已连接", event.model ?? "", event.workdir ? `目录 ${event.workdir}` : ""].filter(Boolean).join(" · ");
    } else {
      text = event.text ?? "";
    }
    if (text) out.push({ at: index, isError: event.isError, kind, text });
  });
  return out;
}

function CliDelegationRow({ entry, now }: { entry: CliDelegationEntry; now: number }) {
  const running = entry.status === "running";
  const [open, setOpen] = useState(false);

  const durationSeconds =
    typeof entry.durationS === "number"
      ? Math.max(0, Math.round(entry.durationS))
      : entry.startedAt > 0
        ? Math.max(0, Math.round((now - entry.startedAt) / 1000))
        : 0;
  const durationLabel = formatSubagentDuration(durationSeconds) || (running ? "0s" : "");

  const abnormal = CLI_ABNORMAL_STATUS_LABELS[entry.status];
  const tokens = cliTokenTotal(entry);
  const model =
    entry.result?.model ??
    (typeof entry.flags?.model === "string" ? entry.flags.model : "");
  const brandHint = CLI_AGENT_BRAND_HINTS[entry.agent];
  const metaItems = [
    model ? CLI_AGENT_LABELS[entry.agent] : "",
    entry.execution === "background" ? "后台" : "",
    tokens > 0 ? `${formatTokens(tokens)} tok` : "",
    abnormal ?? "",
  ].filter(Boolean);

  const goalText = entry.promptExcerpt || CLI_AGENT_LABELS[entry.agent];
  const mappedStatus: SubagentStatus = running
    ? "running"
    : entry.status === "failed" || entry.status === "killed" || entry.status === "lost"
      ? "failed"
      : "completed";
  const trace = useMemo(
    () => prepareSubagentTrace(cliStreamEntries(entry), mappedStatus),
    [entry, mappedStatus],
  );
  const traceLastSummary = trace.summaries.at(-1);
  const lastSummary =
    entry.errorText && traceLastSummary?.isError !== true
      ? {
          at: entry.completedAt ?? entry.startedAt,
          kind: "summary" as const,
          text: entry.errorText,
          isError: true,
        }
      : traceLastSummary;

  const metaParts = open
    ? [
        entry.mode ? (CLI_MODE_LABELS[entry.mode] ?? "") : "",
        entry.result?.numTurns !== undefined ? `${entry.result.numTurns} 轮` : "",
        entry.exitCode !== undefined && entry.exitCode !== null && entry.exitCode !== 0
          ? `退出码 ${entry.exitCode}`
          : "",
      ].filter(Boolean)
    : [];

  const hasTraceItems = trace.items.length > 0;
  const toggleLabel = hasTraceItems
    ? open
      ? "收起工具调用"
      : `查看 ${trace.items.length} 次工具调用`
    : open
      ? "收起委派详情"
      : "查看委派详情";
  const toggleOpen = () => setOpen((value) => !value);

  return (
    <article
      className={s.card}
      data-agent={entry.agent}
      data-status={mappedStatus}
      data-running={running ? "true" : undefined}
    >
      <SubagentCardHeader
        statusIcon={<CliStatusIcon status={entry.status} />}
        goal={goalText} model={model || undefined} brandHint={brandHint}
        fallbackModelLabel={CLI_AGENT_LABELS[entry.agent]} metaItems={metaItems}
        durationLabel={durationLabel} running={running} open={open} expandable
        collapseLabel={open ? "收起外部 Agent 详情" : "展开外部 Agent 详情"} onToggleOpen={toggleOpen}
      />
      <SubagentTraceList items={trace.items} expanded={open} />
      {trace.live ? <SubagentLiveStatus live={trace.live} /> : null}
      {lastSummary ? <SubagentSummaryBlock entry={lastSummary} /> : null}
      <Collapsible open={open} speed="fast">
        <div className={s.files}>
          <span className={s.filesLabel}>详情{metaParts.length > 0 ? ` · ${metaParts.join(" · ")}` : ""}</span>
          <CliDelegationDetails entry={entry} running={running} />
        </div>
      </Collapsible>
      <div className={s.controls}>
        <div className={s.controlRow}>
          <div className={s.controlLeading}>
            <SubagentTraceToggle open={open} label={toggleLabel} onToggle={toggleOpen} />
          </div>
        </div>
      </div>
    </article>
  );
}

function DelegationGroup({
  group,
  now,
  inspection,
}: {
  group: RootGroup;
  now: number;
  inspection?: SubagentInspectionControl;
}) {
  if (group.nodes.length === 1 && group.taskCount <= 1) {
    return <SubagentRow node={group.nodes[0]!} depth={0} now={now} inspection={inspection} />;
  }
  const activeWorkers = group.nodes.filter(
    (nd) => nd.status === "running" || nd.status === "queued",
  ).length;
  return (
    <section className={s.group}>
      <p className={s.groupLabel}>
        {group.delegationIndex > 0 ? `并行委派 #${group.delegationIndex} · ` : ""}
        {group.nodes.length} 个子 Agent
        {activeWorkers > 0 ? <span className={s.groupActive}> · {activeWorkers} 运行中</span> : null}
      </p>
      <div className={s.groupBody}>
        {group.nodes.map((node) => (
          <SubagentRow key={node.id} node={node} depth={0} now={now} inspection={inspection} />
        ))}
      </div>
    </section>
  );
}

export interface SubagentPanelContentProps {
  sessionId?: string;
  subagents: SubagentProgress[];
  cliDelegations?: CliDelegationEntry[];
  onClearFinished?: () => void;
  /** Legacy standalone SubagentPanel renders its own header clear button. */
  showToolbarClear?: boolean;
  /** Optional low-weight Swarm / Zerg mode switcher tucked inside the tab. */
  swarmMode?: SessionSwarmModeController;
}

export function SubagentPanelContent({
  sessionId,
  subagents,
  cliDelegations = [],
  onClearFinished,
  showToolbarClear = true,
  swarmMode,
}: SubagentPanelContentProps) {
  const { stop, stopAll } = useSubagentControl(sessionId);
  const controls = useMemo(
    () => (sessionId ? { stop, stopAll } : null),
    [sessionId, stop, stopAll],
  );
  const tree = useMemo(() => buildSubagentTree(subagents), [subagents]);
  const flat = useMemo(() => flattenSubagents(tree), [tree]);
  const { attention, completed, ordered } = useMemo(() => triageSubagentRoots(tree), [tree]);
  const attentionGroups = useMemo(() => groupDelegations(attention), [attention]);
  const hasAttention = attention.length > 0;
  const visibleCompleted = hasAttention ? [] : completed.slice(0, COMPLETED_SUBAGENT_VISIBLE_LIMIT);
  const overflowCompleted = hasAttention ? completed : completed.slice(COMPLETED_SUBAGENT_VISIBLE_LIMIT);
  const active = activeSubagentCount(flat) + activeCliDelegationCount(cliDelegations);
  const storeTone = useSessionSubagentTone(sessionId ? [sessionId] : []);
  const propTone = useMemo(
    () => computeSubagentAggregateTone(flat, cliDelegations.map((entry) => entry.status)),
    [cliDelegations, flat],
  );
  const aggregateTone = flat.length > 0 || cliDelegations.length > 0 ? propTone : storeTone;
  const finishedCount =
    flat.filter((nd) => nd.status !== "running" && nd.status !== "queued").length +
    cliDelegations.filter((entry) => entry.status !== "running").length;
  const runningControllableIds = useMemo(
    () =>
      flat
        .filter((nd) => nd.status === "running" && !nd.id.startsWith("delegate-tool:"))
        .map((nd) => nd.id),
    [flat],
  );

  const [stopAllPending, setStopAllPending] = useState(false);
  const [stopAllNotice, setStopAllNotice] = useState<{
    text: string;
    kind: "status" | "error";
  } | null>(null);
  const stopAllGenRef = useRef(0);
  const activeSessionRef = useRef(sessionId);
  activeSessionRef.current = sessionId;

  useEffect(() => {
    stopAllGenRef.current += 1;
    setStopAllPending(false);
    setStopAllNotice(null);
    return () => {
      stopAllGenRef.current += 1;
    };
  }, [sessionId]);

  useEffect(() => {
    if (!stopAllNotice) return;
    if (stopAllNotice.kind === "status" && runningControllableIds.length === 0) {
      setStopAllNotice(null);
      return;
    }
    const timer = window.setTimeout(() => setStopAllNotice(null), 5000);
    return () => window.clearTimeout(timer);
  }, [runningControllableIds.length, stopAllNotice]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const pendingScrollIdRef = useRef<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [completedOpen, setCompletedOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    pendingScrollIdRef.current = null;
    setExpandedId(null);
    setCompletedOpen(false);
  }, [sessionId]);
  useEffect(() => {
    const targetId = pendingScrollIdRef.current;
    if (!targetId || targetId !== expandedId) return;
    pendingScrollIdRef.current = null;
    const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(targetId) : targetId.replace(/["\\]/g, "\\$&");
    scrollRef.current?.querySelector<HTMLElement>(`[data-subagent-id="${escaped}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [completedOpen, expandedId]);
  useEffect(() => {
    if (active <= 0) return;
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [active]);

  const orderedIds = useMemo(() => ordered.map((node) => node.id), [ordered]);
  const inspection = useMemo<SubagentInspectionControl>(
    () => ({
      expandedId,
      orderedIds,
      onToggle: (id: string) => setExpandedId((cur) => (cur === id ? null : id)),
      onStep: (delta: -1 | 1) => {
        if (!expandedId) return;
        const idx = orderedIds.indexOf(expandedId);
        const nextIdx = idx + delta;
        if (idx < 0 || nextIdx < 0 || nextIdx >= orderedIds.length) return;
        const targetId = orderedIds[nextIdx]!;
        if (overflowCompleted.some((node) => node.id === targetId)) setCompletedOpen(true);
        pendingScrollIdRef.current = targetId;
        setExpandedId(targetId);
      },
    }),
    [expandedId, orderedIds, overflowCompleted],
  );

  const completedCount =
    flat.filter((nd) => nd.status === "completed").length +
    cliDelegations.filter((entry) => entry.status === "completed").length;
  const failed =
    flat.filter((nd) => nd.status === "failed" || nd.status === "interrupted").length +
    cliDelegations.filter(
      (entry) => entry.status === "failed" || entry.status === "killed" || entry.status === "lost",
    ).length;
  const tokens =
    flat.reduce((sum, nd) => sum + (nd.inputTokens ?? 0) + (nd.outputTokens ?? 0), 0) +
    cliDelegations.reduce((sum, entry) => sum + cliTokenTotal(entry), 0);

  const summary = [
    active > 0 ? `运行中 ${active}` : "",
    completedCount > 0 ? `已完成 ${completedCount}` : "",
    failed > 0 ? `失败 ${failed}` : "",
    tokens > 0 ? `${formatTokens(tokens)} tok` : "",
  ].filter(Boolean);
  const summaryText =
    summary.length > 0 ? summary.join(" · ") : `${flat.length + cliDelegations.length} 个子 Agent`;

  const canClear = showToolbarClear && Boolean(onClearFinished) && finishedCount > 0;
  const canStopAll = Boolean(controls?.stopAll) && runningControllableIds.length > 0;
  const hasItems = flat.length > 0 || cliDelegations.length > 0;

  const handleStopAll = async () => {
    if (!controls?.stopAll || stopAllPending || runningControllableIds.length === 0) return;
    const reqGen = ++stopAllGenRef.current;
    const targetSessionId = sessionId;
    setStopAllPending(true);
    setStopAllNotice(null);
    try {
      const result = await controls.stopAll(runningControllableIds);
      if (stopAllGenRef.current !== reqGen || activeSessionRef.current !== targetSessionId) return;
      setStopAllNotice({
        kind: "status",
        text:
          result.interrupted > 0
            ? `已请求停止 ${result.interrupted} 个子任务…`
            : "没有可停止的运行中子任务。",
      });
    } catch (error) {
      if (stopAllGenRef.current !== reqGen || activeSessionRef.current !== targetSessionId) return;
      setStopAllNotice({ kind: "error", text: humanizeGatewayError(error) });
    } finally {
      if (stopAllGenRef.current === reqGen && activeSessionRef.current === targetSessionId) {
        setStopAllPending(false);
      }
    }
  };

  return (
    <SubagentControlContext.Provider value={controls}>
      <div
        className={s.embedded}
        data-testid={hasItems ? "preview-rail-subagents-tab" : undefined}
        data-aggregate-tone={hasItems ? aggregateTone : undefined}
      >
        {swarmMode ? <SwarmModeBar swarmMode={swarmMode} /> : null}
        {!hasItems ? (
          <div className={s.empty} data-testid="preview-rail-subagents-empty">
            <NavAgentIcon size={28} className={s.emptyIcon} aria-hidden />
            <p className={s.emptyTitle}>还没有子 Agent</p>
            <p className={s.emptyDesc}>
              当这个对话派出子 Agent（委派或并行任务），或调用 Claude Code、Codex、DeepSeek Harness、Gemini CLI 等外部编程 Agent 时，
              这里会实时显示它们的层级、状态和输出。
            </p>
          </div>
        ) : (
          <>
            <div className={subagentSwarmStyles.summaryWrap} data-aggregate-tone={aggregateTone}>
              <div className={subagentSwarmStyles.summaryRow}>
                <div className={s.summaryLead}>
                  <SubagentToneBadge tone={aggregateTone} />
                  <p className={s.summaryText}>{summaryText}</p>
                </div>
                {canStopAll || canClear ? (
                  <div className={subagentSwarmStyles.summaryActions}>
                    {canStopAll ? (
                      <Button
                        size="xs"
                        variant="outline"
                        tone="danger"
                        disabled={stopAllPending}
                        aria-label={stopAllPending ? "正在停止全部子任务…" : "全部停止"}
                        onClick={() => void handleStopAll()}
                      >
                        {stopAllPending ? "停止中…" : "全部停止"}
                      </Button>
                    ) : null}
                    {canClear ? (
                      <button
                        className={s.clearFinished}
                        type="button"
                        onClick={onClearFinished}
                        title="移除已结束的子 Agent 和委派记录"
                      >
                        清空已结束
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
              {stopAllNotice ? (
                <p className={subagentSwarmStyles.summaryNotice} role="status">
                  {stopAllNotice.text}
                </p>
              ) : null}
            </div>
            <div ref={scrollRef} className={s.scroll}>
              {cliDelegations.length > 0 ? (
                <section className={s.group}>
                  <p className={s.groupLabel}>
                    外部编程 Agent · {cliDelegations.length} 个
                    {activeCliDelegationCount(cliDelegations) > 0 ? (
                      <span className={s.groupActive}>
                        {" "}
                        · {activeCliDelegationCount(cliDelegations)} 运行中
                      </span>
                    ) : null}
                  </p>
                  <div className={s.groupBody}>
                    {cliDelegations.map((entry) => (
                      <CliDelegationRow key={entry.id} entry={entry} now={now} />
                    ))}
                  </div>
                </section>
              ) : null}
              {attentionGroups.map((group) => (
                <DelegationGroup key={group.id} group={group} now={now} inspection={inspection} />
              ))}
              {visibleCompleted.length > 0 ? (
                <section className={s.group} data-testid="subagent-completed-visible">
                  <div className={s.groupBody}>
                    {visibleCompleted.map((node) => (
                      <SubagentRow key={node.id} node={node} depth={0} now={now} inspection={inspection} />
                    ))}
                  </div>
                </section>
              ) : null}
              {overflowCompleted.length > 0 ? (
                <section className={s.group} data-testid="subagent-completed-fold">
                  <button
                    type="button"
                    className={s.completedToggle}
                    data-testid="subagent-completed-toggle"
                    aria-expanded={completedOpen}
                    onClick={() => setCompletedOpen((value) => !value)}
                  >
                    <CollapsibleChevron open={completedOpen} size={12} speed="fast" />
                    <span>
                      {hasAttention
                        ? completedOpen
                          ? `收起已完成（${overflowCompleted.length}）`
                          : `已完成（${overflowCompleted.length}）`
                        : completedOpen
                          ? `收起其余 ${overflowCompleted.length} 条`
                          : `展开其余 ${overflowCompleted.length} 条`}
                    </span>
                  </button>
                  <Collapsible open={completedOpen} speed="fast">
                    <div className={s.groupBody}>
                      {overflowCompleted.map((node) => (
                        <SubagentRow key={node.id} node={node} depth={0} now={now} inspection={inspection} />
                      ))}
                    </div>
                  </Collapsible>
                </section>
              ) : null}
            </div>
          </>
        )}
      </div>
    </SubagentControlContext.Provider>
  );
}

export function SubagentPanel({
  sessionId,
  subagents,
  cliDelegations = [],
  onClose,
  onClearFinished,
  swarmMode,
}: {
  sessionId?: string;
  subagents: SubagentProgress[];
  cliDelegations?: CliDelegationEntry[];
  onClose: () => void;
  onClearFinished?: () => void;
  swarmMode?: SessionSwarmModeController;
}) {
  const tree = useMemo(() => buildSubagentTree(subagents), [subagents]);
  const flat = useMemo(() => flattenSubagents(tree), [tree]);
  const storeTone = useSessionSubagentTone(sessionId ? [sessionId] : []);
  const propTone = useMemo(() => computeSubagentAggregateTone(flat, cliDelegations.map((entry) => entry.status)), [cliDelegations, flat]);
  const aggregateTone = flat.length > 0 || cliDelegations.length > 0 ? propTone : storeTone;
  const finishedCount =
    flat.filter((nd) => nd.status !== "running" && nd.status !== "queued").length +
    cliDelegations.filter((entry) => entry.status !== "running").length;

  const { width, resizing, onResizeStart } = usePanelWidth(360, 280, 640);

  return (
    <aside
      className={s.panel}
      aria-label="子 Agent 面板"
      data-resizing={resizing ? "true" : undefined}
      data-aggregate-tone={aggregateTone}
      style={{ width, flexBasis: width }}
    >
      <PanelResizeHandle ariaLabel="调整子 Agent 面板宽度" resizing={resizing} onPointerDown={onResizeStart} />
      <header className={s.header}>
        <span className={s.headerTitle}>
          <NavAgentIcon size={16} aria-hidden />
          子 Agent
          <SubagentToneBadge tone={aggregateTone} />
        </span>
        <div className={s.headerActions}>
          {onClearFinished && finishedCount > 0 ? (
            <button
              className={s.clearFinished}
              type="button"
              onClick={onClearFinished}
              title="移除已结束的子 Agent 和委派记录"
            >
              清空已结束
            </button>
          ) : null}
          <button className={s.close} type="button" onClick={onClose} aria-label="关闭子 Agent 面板">
            <CtrlCloseIcon size={16} aria-hidden />
          </button>
        </div>
      </header>
      <SubagentPanelContent
        sessionId={sessionId}
        subagents={subagents}
        cliDelegations={cliDelegations}
        onClearFinished={onClearFinished}
        showToolbarClear={false}
        swarmMode={swarmMode}
      />
    </aside>
  );
}
