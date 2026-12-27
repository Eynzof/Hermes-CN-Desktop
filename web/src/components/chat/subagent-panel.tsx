import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useAtomValue } from "jotai";
import {
  AiTerminalIcon,
  ChatCopyIcon,
  CtrlChevronRightIcon,
  CtrlCloseIcon,
  NavAgentIcon,
  SysSuccessIcon,
  SysWarnIcon,
} from "@hermes/icons";
import { LoadingIndicator } from "@hermes/shared-ui";
import { CopyButton } from "@/components/ui/copy-button";
import { MarkdownText } from "@/components/chat/markdown-renderer";
import { useSubagentControl } from "@/hooks/use-gateway";
import { humanizeGatewayError } from "@/lib/gateway-result";
import { formatTokens } from "@/lib/format";
import { stripMarkdownPreview } from "@/lib/strip-markdown-preview";
import {
  activeCliDelegationCount,
  cliDelegationsBySessionAtom,
  type CliDelegationEntry,
} from "@/stores/cli-delegations";
import {
  activeSubagentCount,
  buildSubagentTree,
  flattenSubagents,
  subagentsBySessionAtom,
  type SubagentNode,
  type SubagentProgress,
  type SubagentStatus,
  type SubagentStreamEntry,
} from "@/stores/subagents";
import { PanelResizeHandle, usePanelWidth } from "./panel-resize";
import s from "./subagent-panel.module.css";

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

function fmtDuration(seconds: number | undefined): string {
  if (!seconds || seconds <= 0) return "";
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const m = Math.floor(seconds / 60);
  const sec = Math.round(seconds % 60);
  return `${m} 分 ${sec.toString().padStart(2, "0")} 秒`;
}

function fmtAge(updatedAt: number, now: number): string {
  const sec = Math.max(0, Math.round((now - updatedAt) / 1000));
  if (sec < 2) return "刚刚";
  if (sec < 60) return `${sec} 秒前`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m} 分钟前`;
  return `${Math.floor(m / 60)} 小时前`;
}

function StatusIcon({ status }: { status: SubagentStatus }) {
  if (status === "running" || status === "queued") {
    return <span className={s.statusIcon} data-tone="run" aria-label="运行中"><LoadingIndicator size="sm" /></span>;
  }
  if (status === "failed" || status === "interrupted") {
    return <SysWarnIcon className={s.statusIcon} data-tone="err" size={16} aria-label="失败" />;
  }
  return <SysSuccessIcon className={s.statusIcon} data-tone="ok" size={16} aria-label="已完成" />;
}

function streamGlyph(entry: SubagentStreamEntry): ReactNode {
  if (entry.isError) return <SysWarnIcon className={s.streamGlyph} data-tone="err" size={12} aria-hidden />;
  if (entry.kind === "summary") {
    return <SysSuccessIcon className={s.streamGlyph} data-tone="ok" size={12} aria-hidden />;
  }
  return <span className={s.streamDot} data-kind={entry.kind} aria-hidden />;
}

function StreamLine({ entry, active }: { entry: SubagentStreamEntry; active: boolean }) {
  return (
    <div className={s.streamLine} data-error={entry.isError ? "true" : undefined}>
      <span className={s.streamGlyphWrap}>{streamGlyph(entry)}</span>
      <span className={s.streamText} data-kind={entry.kind}>
        {entry.kind === "summary" ? (
          <MarkdownText text={entry.text} />
        ) : entry.kind === "thinking" || entry.kind === "progress" ? (
          stripMarkdownPreview(entry.text) || entry.text
        ) : (
          entry.text
        )}
        {active ? <LoadingIndicator className={s.inlineSpin} size="xs" /> : null}
      </span>
    </div>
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

const SubagentControlContext = createContext<ReturnType<typeof useSubagentControl> | null>(null);

function SubagentActions({ id }: { id: string }) {
  const controls = useContext(SubagentControlContext);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [stopping, setStopping] = useState(false);
  if (!controls) return null;

  const send = async (action: "steer" | "stop") => {
    setPending(true);
    try {
      if (action === "steer") {
        const result = await controls.steer(id, text.trim());
        if (result.status !== "queued") throw new Error("子任务已经结束，或不属于当前对话，没能追加指令。");
        setNotice("指令已送达，子任务会在下一步读取。");
        setText("");
        setEditing(false);
      } else {
        const result = await controls.stop(id);
        setNotice(result.found ? "正在停止，等子任务退出…" : "子任务已经结束或离线。");
        setStopping(result.found);
      }
    } catch (error) {
      setNotice(humanizeGatewayError(error));
    } finally {
      setPending(false);
    }
  };
  return <div className={s.controls}>
    <div className={s.controlButtons}>
      <button type="button" disabled={pending || stopping} onClick={() => setEditing((value) => !value)}>追加指令</button>
      <button type="button" disabled={pending || stopping} onClick={() => void send("stop")}>{stopping ? "正在停止…" : "停止子任务"}</button>
    </div>
    {editing ? <form onSubmit={(event) => { event.preventDefault(); void send("steer"); }}>
      <textarea aria-label="子任务追加指令" value={text} onChange={(event) => setText(event.target.value)} placeholder="补充要求或调整方向…" disabled={pending} />
      <button type="submit" disabled={pending || !text.trim()}>发送指令</button>
    </form> : null}
    {notice ? <p role="status">{notice}</p> : null}
  </div>;
}

function SubagentRow({ node, depth, now }: { node: SubagentNode; depth: number; now: number }) {
  const running = node.status === "running" || node.status === "queued";
  const [open, setOpen] = useState(() => running || depth < 2);

  useEffect(() => {
    if (running) setOpen(true);
  }, [running]);

  const durationSeconds =
    typeof node.durationSeconds === "number"
      ? Math.max(0, Math.round(node.durationSeconds))
      : Math.max(0, Math.round((now - node.startedAt) / 1000));

  const tokens = (node.inputTokens ?? 0) + (node.outputTokens ?? 0);
  const subtitle = [
    node.model,
    fmtDuration(durationSeconds),
    node.toolCount ? `${node.toolCount} 次工具调用` : "",
    tokens ? `${formatTokens(tokens)} tok` : "",
    `更新于 ${fmtAge(node.updatedAt, now)}`,
  ].filter(Boolean);

  const visibleRows = open ? node.stream.slice(-10) : node.stream.slice(-2);
  const fileLines = [...node.filesWritten.map((p) => `+ ${p}`), ...node.filesRead.map((p) => `· ${p}`)];

  return (
    <div className={s.row} style={depth > 0 ? { paddingLeft: 16 } : undefined} data-subagent-id={node.id} data-running={running ? "true" : undefined}>
      <button className={s.rowHead} type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <CtrlChevronRightIcon className={s.chevron} data-open={open ? "true" : undefined} size={12} aria-hidden />
        <StatusIcon status={node.status} />
        <span className={s.rowMain}>
          <span className={s.goal} data-running={running ? "true" : undefined}>
            {node.goal}
          </span>
          {subtitle.length > 0 ? <span className={s.subtitle}>{subtitle.join(" · ")}</span> : null}
        </span>
        {running ? <span className={s.timer}>{fmtDuration(durationSeconds) || "0s"}</span> : null}
      </button>

      {visibleRows.length > 0 ? (
        <div className={s.stream}>
          {visibleRows.map((entry, i) => (
            <StreamLine
              key={`${entry.kind}:${entry.at}:${i}`}
              entry={entry}
              active={running && i === visibleRows.length - 1}
            />
          ))}
        </div>
      ) : null}

      {open && fileLines.length > 0 ? (
        <div className={s.files}>
          <span className={s.filesLabel}>文件</span>
          {fileLines.slice(0, 8).map((line) => (
            <span className={s.fileLine} key={line}>
              {line}
            </span>
          ))}
          {fileLines.length > 8 ? <span className={s.fileMore}>还有 {fileLines.length - 8} 个文件</span> : null}
        </div>
      ) : null}

      {open && node.status === "running" && !node.id.startsWith("delegate-tool:") ? <SubagentActions id={node.id} /> : null}

      {node.children.length > 0 ? (
        <div className={s.children}>
          {node.children.map((child) => (
            <SubagentRow key={child.id} node={child} depth={depth + 1} now={now} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

interface RootGroup {
  id: string;
  delegationIndex: number;
  nodes: SubagentNode[];
  taskCount: number;
}

// Groups parallel workers (same taskCount, started close in time, distinct
// taskIndex) under one delegation header. Ported from upstream agents view.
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

// ── 外部 CLI 委派（Claude Code / Codex，P-047）────────────────────────────

const CLI_AGENT_LABELS: Record<CliDelegationEntry["agent"], string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
};

const CLI_MODE_LABELS: Record<string, string> = {
  print: "单次任务",
  exec: "执行任务",
  review: "代码审查",
  resume: "继续对话",
  interactive: "交互对话",
};

// 只给异常/特殊态配文字——completed/running 由状态图标表达，副标题不再
// 重复「已完成」字样（用户反馈：信息堆叠混乱）。
const CLI_ABNORMAL_STATUS_LABELS: Partial<Record<CliDelegationEntry["status"], string>> = {
  failed: "失败",
  killed: "已终止",
  lost: "状态丢失",
  detached: "已脱离跟踪",
};

function cliTokenTotal(entry: Pick<CliDelegationEntry, "result">): number {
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
  const content = (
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
      copiedLabel={(
        <>
          <span className={s.cliDetailLabel}>{label}</span>
          <span className={s.cliDetailValue}>已复制</span>
          <SysSuccessIcon className={s.cliDetailAction} size={12} aria-hidden />
        </>
      )}
      errorLabel={(
        <>
          <span className={s.cliDetailLabel}>{label}</span>
          <span className={s.cliDetailValue}>复制失败</span>
          <SysWarnIcon className={s.cliDetailAction} size={12} aria-hidden />
        </>
      )}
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

function CliStatusIcon({ status }: { status: CliDelegationEntry["status"] }) {
  if (status === "running") {
    return <span className={s.statusIcon} data-tone="run" aria-label="执行中"><LoadingIndicator size="sm" /></span>;
  }
  if (status === "failed" || status === "killed" || status === "lost") {
    return <SysWarnIcon className={s.statusIcon} data-tone="err" size={16} aria-label="失败" />;
  }
  if (status === "detached") {
    return <AiTerminalIcon className={s.statusIcon} size={16} aria-label="后台运行" />;
  }
  return <SysSuccessIcon className={s.statusIcon} data-tone="ok" size={16} aria-label="已完成" />;
}

function cliStreamEntries(entry: CliDelegationEntry): SubagentStreamEntry[] {
  const out: SubagentStreamEntry[] = [];
  entry.timeline.forEach((event, index) => {
    let text = "";
    let kind: SubagentStreamEntry["kind"] = "progress";
    if (event.kind === "tool_use") {
      kind = "tool";
      const snippet = event.text ? `("${event.text.slice(0, 96)}")` : "";
      text = `${event.toolName ?? "工具"}${snippet}`;
    } else if (event.kind === "result") {
      kind = "summary";
      const eventTokens =
        event.totalTokens ??
        ((event.inputTokens ?? 0) +
          (event.outputTokens ?? 0) +
          (event.cacheCreationInputTokens ?? 0) +
          (event.cacheReadInputTokens ?? 0));
      text = [
        event.isError ? "子任务出错" : "子任务完成",
        event.numTurns !== undefined ? `${event.numTurns} 轮` : "",
        eventTokens > 0 ? `${formatTokens(eventTokens)} tok` : "",
      ]
        .filter(Boolean)
        .join(" · ");
    } else if (event.kind === "init") {
      text = [
        "已连接",
        event.model ?? "",
        event.workdir ? `目录 ${event.workdir}` : "",
      ].filter(Boolean).join(" · ");
    } else {
      text = event.text ?? "";
    }
    if (text) out.push({ at: index, isError: event.isError, kind, text });
  });
  return out;
}

function CliDelegationRow({ entry, now }: { entry: CliDelegationEntry; now: number }) {
  const running = entry.status === "running";
  const [open, setOpen] = useState(running);

  useEffect(() => {
    if (running) setOpen(true);
  }, [running]);

  const durationSeconds =
    typeof entry.durationS === "number"
      ? Math.max(0, Math.round(entry.durationS))
      : entry.startedAt > 0
        ? Math.max(0, Math.round((now - entry.startedAt) / 1000))
        : 0;

  // 一行只说必要的话：代理名 ·（后台）·（异常态说明）。completed/running
  // 由左侧图标表达；时长右置常显；会话 id 等细节收进展开态。
  const abnormal = CLI_ABNORMAL_STATUS_LABELS[entry.status];
  const tokens = cliTokenTotal(entry);
  const model =
    entry.result?.model ??
    (typeof entry.flags?.model === "string" ? entry.flags.model : "");
  const subtitle = [
    CLI_AGENT_LABELS[entry.agent],
    model,
    entry.execution === "background" ? "后台" : "",
    tokens > 0 ? `${formatTokens(tokens)} tok` : "",
    abnormal ?? "",
  ].filter(Boolean);

  const stream = cliStreamEntries(entry);
  const visibleRows = open ? stream.slice(-10) : stream.slice(-2);
  const metaParts = open
    ? [
        entry.mode ? (CLI_MODE_LABELS[entry.mode] ?? "") : "",
        entry.result?.numTurns !== undefined ? `${entry.result.numTurns} 轮` : "",
        entry.exitCode !== undefined && entry.exitCode !== null && entry.exitCode !== 0
          ? `退出码 ${entry.exitCode}`
          : "",
      ].filter(Boolean)
    : [];

  return (
    <div className={s.row} data-running={running ? "true" : undefined}>
      <button className={s.rowHead} type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <CtrlChevronRightIcon className={s.chevron} data-open={open ? "true" : undefined} size={12} aria-hidden />
        <CliStatusIcon status={entry.status} />
        <span className={s.rowMain}>
          <span className={s.goal} data-running={running ? "true" : undefined}>
            {entry.promptExcerpt || CLI_AGENT_LABELS[entry.agent]}
          </span>
          {subtitle.length > 0 ? <span className={s.subtitle}>{subtitle.join(" · ")}</span> : null}
        </span>
        <span className={s.timer}>{fmtDuration(durationSeconds) || (running ? "0s" : "")}</span>
      </button>

      {visibleRows.length > 0 ? (
        <div className={s.stream}>
          {visibleRows.map((line, i) => (
            <StreamLine key={`${line.kind}:${line.at}:${i}`} entry={line} active={running && i === visibleRows.length - 1} />
          ))}
        </div>
      ) : null}

      {open ? (
        <div className={s.files}>
          <span className={s.filesLabel}>
            详情{metaParts.length > 0 ? ` · ${metaParts.join(" · ")}` : ""}
          </span>
          <CliDelegationDetails entry={entry} running={running} />
        </div>
      ) : null}
    </div>
  );
}

function DelegationGroup({ group, now }: { group: RootGroup; now: number }) {
  if (group.nodes.length === 1 && group.taskCount <= 1) {
    return <SubagentRow node={group.nodes[0]!} depth={0} now={now} />;
  }
  const activeWorkers = group.nodes.filter((nd) => nd.status === "running" || nd.status === "queued").length;
  return (
    <section className={s.group}>
      <p className={s.groupLabel}>
        {group.delegationIndex > 0 ? `委派 #${group.delegationIndex} · ` : ""}
        {group.nodes.length} 个并行子 Agent
        {activeWorkers > 0 ? <span className={s.groupActive}> · {activeWorkers} 个运行中</span> : null}
      </p>
      <div className={s.groupBody}>
        {group.nodes.map((node) => (
          <SubagentRow key={node.id} node={node} depth={0} now={now} />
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
}

export function SubagentPanelContent({
  sessionId,
  subagents,
  cliDelegations = [],
  onClearFinished,
  showToolbarClear = true,
}: SubagentPanelContentProps) {
  const { steer, stop } = useSubagentControl(sessionId);
  const controls = useMemo(() => (sessionId ? { steer, stop } : null), [sessionId, steer, stop]);
  const tree = useMemo(() => buildSubagentTree(subagents), [subagents]);
  const flat = useMemo(() => flattenSubagents(tree), [tree]);
  const groups = useMemo(() => groupDelegations(tree), [tree]);
  const active = activeSubagentCount(flat) + activeCliDelegationCount(cliDelegations);
  // 已结束的行（内部终态 + 外部非 running）保留在面板里供 debug，可手动清空。
  const finishedCount =
    flat.filter((nd) => nd.status !== "running" && nd.status !== "queued").length +
    cliDelegations.filter((entry) => entry.status !== "running").length;

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (active <= 0) return;
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [active]);

  const failed =
    flat.filter((nd) => nd.status === "failed" || nd.status === "interrupted").length +
    cliDelegations.filter((entry) =>
      entry.status === "failed" || entry.status === "killed" || entry.status === "lost"
    ).length;
  const tools = flat.reduce((sum, nd) => sum + (nd.toolCount ?? 0), 0);
  const files = flat.reduce((sum, nd) => sum + nd.filesRead.length + nd.filesWritten.length, 0);
  const tokens =
    flat.reduce((sum, nd) => sum + (nd.inputTokens ?? 0) + (nd.outputTokens ?? 0), 0) +
    cliDelegations.reduce((sum, entry) => sum + cliTokenTotal(entry), 0);

  const summary = [
    `${flat.length + cliDelegations.length} 个子 Agent`,
    active > 0 ? `${active} 个运行中` : "",
    failed > 0 ? `${failed} 个失败` : "",
    tools > 0 ? `${tools} 次工具调用` : "",
    files > 0 ? `${files} 个文件` : "",
    tokens > 0 ? `${formatTokens(tokens)} tok` : "",
  ].filter(Boolean);

  const canClear = showToolbarClear && Boolean(onClearFinished) && finishedCount > 0;
  const hasItems = flat.length > 0 || cliDelegations.length > 0;

  return (
    <SubagentControlContext.Provider value={controls}>
      {!hasItems ? (
        <div className={s.empty} data-testid="preview-rail-subagents-empty">
          <NavAgentIcon size={28} className={s.emptyIcon} aria-hidden />
          <p className={s.emptyTitle}>还没有子 Agent</p>
          <p className={s.emptyDesc}>
            当这个对话派出子 Agent（委派或并行任务），或调用 Claude Code、Codex 等外部编程 Agent 时，
            这里会实时显示它们的层级、状态和输出。
          </p>
        </div>
      ) : (
        <div className={s.embedded} data-testid="preview-rail-subagents-tab">
          {flat.length > 0 || canClear ? (
            <div className={s.summaryBar}>
              <p className={s.summaryText}>{summary.join(" · ")}</p>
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
          <div className={s.scroll}>
            {cliDelegations.length > 0 ? (
              <section className={s.group}>
                <p className={s.groupLabel}>
                  外部编程 Agent · {cliDelegations.length} 个
                  {activeCliDelegationCount(cliDelegations) > 0 ? (
                    <span className={s.groupActive}> · {activeCliDelegationCount(cliDelegations)} 个运行中</span>
                  ) : null}
                </p>
                <div className={s.groupBody}>
                  {cliDelegations.map((entry) => (
                    <CliDelegationRow key={entry.id} entry={entry} now={now} />
                  ))}
                </div>
              </section>
            ) : null}
            {groups.map((group) => (
              <DelegationGroup key={group.id} group={group} now={now} />
            ))}
          </div>
        </div>
      )}
    </SubagentControlContext.Provider>
  );
}

export function SubagentPanel({
  sessionId,
  subagents,
  cliDelegations = [],
  onClose,
  onClearFinished,
}: {
  sessionId?: string;
  subagents: SubagentProgress[];
  cliDelegations?: CliDelegationEntry[];
  onClose: () => void;
  onClearFinished?: () => void;
}) {
  const tree = useMemo(() => buildSubagentTree(subagents), [subagents]);
  const flat = useMemo(() => flattenSubagents(tree), [tree]);
  const finishedCount =
    flat.filter((nd) => nd.status !== "running" && nd.status !== "queued").length +
    cliDelegations.filter((entry) => entry.status !== "running").length;

  const { width, onResizeStart } = usePanelWidth(360, 280, 640);

  return (
    <aside
      className={s.panel}
      aria-label="子 Agent 面板"
      style={{ width, flexBasis: width }}
    >
      <PanelResizeHandle ariaLabel="调整子 Agent 面板宽度" onPointerDown={onResizeStart} />
      <header className={s.header}>
        <span className={s.headerTitle}>
          <NavAgentIcon size={16} aria-hidden />
          子 Agent
        </span>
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
      </header>
      <SubagentPanelContent
        sessionId={sessionId}
        subagents={subagents}
        cliDelegations={cliDelegations}
        onClearFinished={onClearFinished}
        showToolbarClear={false}
      />
    </aside>
  );
}
