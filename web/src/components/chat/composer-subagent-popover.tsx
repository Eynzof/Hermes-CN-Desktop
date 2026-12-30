import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ChatSubsessionIcon } from "@hermes/icons";
import { Popover } from "@hermes/shared-ui";
import { useSubagentControl } from "@/hooks/use-gateway";
import { formatTokens } from "@/lib/format";
import { humanizeGatewayError } from "@/lib/gateway-result";
import { SUBAGENT_CONTINUE_UNSUPPORTED_MESSAGE } from "@/lib/subagent-rpc";
import {
  buildSubagentTree,
  flattenSubagents,
  isSyntheticSubagentId,
  triageSubagentRoots,
  type SubagentProgress,
} from "@/stores/subagents";
import { SubagentStatusIcon } from "./subagent-card-parts";
import {
  formatSubagentDuration,
  formatSubagentModelName,
  prepareSubagentTrace,
} from "./subagent-trace-format";
import s from "./composer-subagent-popover.module.css";

const DEFAULT_RESUME_PROMPT = "请从中断处继续完成剩余任务。";

type SubagentCapsuleTone = "err" | "run" | "done";

export interface ComposerSubagentPopoverProps {
  sessionId?: string;
  ownerProfile?: string | null;
  subagents: readonly SubagentProgress[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  shouldSuppressCloseAutoFocus?: () => boolean;
  onOpenSubagentDetail?: (subagentId: string) => void;
  onSubagentContinued?: () => void;
}

function resolveActivityLine(item: SubagentProgress): { text: string; isError: boolean } {
  const trace = prepareSubagentTrace(item.stream, item.status, item.currentTool);
  if (item.status === "running" || item.status === "queued") {
    if (trace.live?.text) return { text: trace.live.text, isError: false };
    if (item.lastTool) return { text: `正在调用 ${item.lastTool}`, isError: false };
    return { text: item.status === "queued" ? "排队等待执行…" : "运行中…", isError: false };
  }
  const summary = trace.summaries.at(-1)?.text || item.summary;
  if (summary) {
    const singleLine = summary.replace(/\s+/g, " ").trim();
    return { text: singleLine, isError: item.status === "failed" };
  }
  if (item.status === "failed") return { text: "子任务异常中止", isError: true };
  if (item.status === "interrupted") return { text: "已手动停止", isError: false };
  return { text: "已完成，结果已回流主会话", isError: false };
}

interface RowNotice {
  text: string;
  tone?: "normal" | "warn" | "err";
}

function SubagentPopoverItem({
  item,
  expanded,
  now,
  canControl,
  onToggle,
  onSteer,
  onStop,
  onContinue,
  onOpenDetail,
}: {
  item: SubagentProgress;
  expanded: boolean;
  now: number;
  canControl: boolean;
  onToggle: () => void;
  onSteer: (subagentId: string, text: string) => Promise<{ status: "queued" | "rejected" }>;
  onStop: (subagentId: string) => Promise<{ found: boolean }>;
  onContinue: (
    subagentId: string,
    text: string,
  ) => Promise<{ status: "continued" | "rejected"; error?: string | null; unsupported?: boolean }>;
  onOpenDetail: () => void;
}) {
  const [inputText, setInputText] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<RowNotice | null>(null);

  const isRunning = item.status === "running" || item.status === "queued";
  const isFailed = item.status === "failed";
  const controllable = canControl && !isSyntheticSubagentId(item.id);
  const steerBlocked = item.acceptingSteer === false;
  const activity = useMemo(() => resolveActivityLine(item), [item]);
  const durationSeconds =
    typeof item.durationSeconds === "number"
      ? Math.max(0, Math.round(item.durationSeconds))
      : Math.max(0, Math.round((now - item.startedAt) / 1000));
  const durationLabel = formatSubagentDuration(durationSeconds) || (isRunning ? "0s" : "");
  const tokens = (item.inputTokens ?? 0) + (item.outputTokens ?? 0);
  const metaParts = [
    formatSubagentModelName(item.model),
    item.toolCount ? `${item.toolCount} 次调用` : "",
    tokens > 0 ? `${formatTokens(tokens)} tok` : "",
  ].filter(Boolean);

  const handleSteerSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = inputText.trim();
    if (!trimmed || busy || !controllable || steerBlocked) return;
    setBusy(true);
    setNotice(null);
    try {
      const result = await onSteer(item.id, trimmed);
      if (result.status === "queued") {
        setInputText("");
        setNotice({ text: "插话已排队，将在下一轮工具边界生效。" });
      } else {
        setNotice({ text: "插话未送达，子任务可能已结束。", tone: "warn" });
      }
    } catch (error) {
      setNotice({ text: humanizeGatewayError(error), tone: "err" });
    } finally {
      setBusy(false);
    }
  };

  const handleStopClick = async () => {
    if (busy || !controllable) return;
    setBusy(true);
    setNotice(null);
    try {
      const result = await onStop(item.id);
      setNotice({
        text: result.found ? "已发送停止信号，等待退出…" : "子任务已经结束或离线。",
      });
    } catch (error) {
      setNotice({ text: humanizeGatewayError(error), tone: "err" });
    } finally {
      setBusy(false);
    }
  };

  const handleContinueSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = inputText.trim() || (isFailed ? DEFAULT_RESUME_PROMPT : "");
    if (!trimmed || busy || !controllable) return;
    setBusy(true);
    setNotice(null);
    try {
      const result = await onContinue(item.id, trimmed);
      if (result.unsupported) {
        setNotice({
          text: result.error || SUBAGENT_CONTINUE_UNSUPPORTED_MESSAGE,
          tone: "warn",
        });
      } else if (result.status === "continued") {
        setInputText("");
        setNotice({ text: "已恢复子会话并继续执行…" });
      } else {
        setNotice({
          text: result.error || "无法继续该子会话，请在主会话中继续追问。",
          tone: "warn",
        });
      }
    } catch (error) {
      setNotice({ text: humanizeGatewayError(error), tone: "err" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className={s.item}
      data-testid="subagent-popover-item"
      data-subagent-id={item.id}
      data-status={item.status}
    >
      <button
        type="button"
        className={s.row}
        aria-expanded={expanded}
        onClick={onToggle}
      >
        <span className={s.rowStatus}>
          <SubagentStatusIcon status={item.status} />
        </span>
        <span className={s.rowMain}>
          <span className={s.rowTitle}>{item.goal}</span>
          <span className={s.rowSub} data-error={activity.isError ? "true" : undefined}>
            {activity.text}
          </span>
        </span>
        {durationLabel ? <span className={s.elapsed}>{durationLabel}</span> : null}
      </button>

      {expanded ? (
        <div className={s.quickControls} data-testid="subagent-popover-controls">
          {controllable && isRunning ? (
            <form className={s.quickForm} onSubmit={(event) => void handleSteerSubmit(event)}>
              <input
                type="text"
                className={s.quickInput}
                value={inputText}
                onChange={(event) => setInputText(event.target.value)}
                placeholder={steerBlocked ? "子任务即将收尾，暂不接受插话" : "原地插话纠偏…"}
                aria-label="原地插话纠偏"
                disabled={busy || steerBlocked}
              />
              <button
                type="submit"
                className={`${s.miniBtn} ${s.miniBtnPrimary}`}
                disabled={busy || steerBlocked || !inputText.trim()}
              >
                插话
              </button>
              <button
                type="button"
                className={`${s.miniBtn} ${s.miniBtnDanger}`}
                disabled={busy}
                onClick={() => void handleStopClick()}
              >
                停止
              </button>
            </form>
          ) : null}

          {controllable && !isRunning ? (
            <form className={s.quickForm} onSubmit={(event) => void handleContinueSubmit(event)}>
              <input
                type="text"
                className={s.quickInput}
                value={inputText}
                onChange={(event) => setInputText(event.target.value)}
                placeholder={isFailed ? "输入指令或直接从断点继续…" : "基于此子会话继续追问…"}
                aria-label={isFailed ? "从断点继续指令" : "续聊指令"}
                disabled={busy}
              />
              <button
                type="submit"
                className={`${s.miniBtn} ${s.miniBtnPrimary}`}
                disabled={busy || (!isFailed && !inputText.trim())}
              >
                {isFailed ? "从断点继续" : "续聊"}
              </button>
            </form>
          ) : null}

          {notice || (controllable && isRunning && steerBlocked) ? (
            <p className={s.quickNotice} data-tone={notice?.tone} role="status">
              {notice ? notice.text : "当前子会话正在收尾，暂不接受插话。"}
            </p>
          ) : null}

          <div className={s.quickMeta}>
            <span className={s.quickMetaText}>
              {metaParts.length > 0 ? metaParts.join(" · ") : item.id}
            </span>
            <button
              type="button"
              className={s.miniBtn}
              onClick={onOpenDetail}
            >
              打开完整对话 ↗
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Left peer floating micro-capsule (`[ <ChatSubsessionIcon /> 子会话 · ... ]`)
 * paired with a floating quick-control popover (triage order, completed folding,
 * inline steer/stop, continue with graceful fallback, and detail drill-down trigger).
 */
export function ComposerSubagentPopover({
  sessionId,
  ownerProfile,
  subagents,
  open,
  onOpenChange,
  shouldSuppressCloseAutoFocus,
  onOpenSubagentDetail,
  onSubagentContinued,
}: ComposerSubagentPopoverProps) {
  const { steer, stop, stopAll, continueSubagent } = useSubagentControl(sessionId, ownerProfile);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [completedOpen, setCompletedOpen] = useState(false);
  const [stopAllBusy, setStopAllBusy] = useState(false);
  const [stopAllNotice, setStopAllNotice] = useState("");
  const [now, setNow] = useState(() => Date.now());

  const tree = useMemo(() => buildSubagentTree(subagents), [subagents]);
  const { attention, completed } = useMemo(() => triageSubagentRoots(tree), [tree]);
  const attentionItems = useMemo(() => flattenSubagents(attention), [attention]);
  const completedItems = useMemo(() => flattenSubagents(completed), [completed]);
  const allOrdered = useMemo(
    () => [...attentionItems, ...completedItems],
    [attentionItems, completedItems],
  );

  const failedCount = useMemo(
    () => subagents.filter((item) => item.status === "failed").length,
    [subagents],
  );
  const runningCount = useMemo(
    () => subagents.filter((item) => item.status === "running" || item.status === "queued").length,
    [subagents],
  );
  const runningControllableIds = useMemo(
    () =>
      subagents
        .filter((item) => item.status === "running" && !isSyntheticSubagentId(item.id))
        .map((item) => item.id),
    [subagents],
  );

  const tone: SubagentCapsuleTone =
    failedCount > 0 ? "err" : runningCount > 0 ? "run" : "done";

  const prevOpenRef = useRef(false);
  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (open && !wasOpen) {
      setNow(Date.now());
      setExpandedId(allOrdered[0]?.id ?? null);
    }
  }, [allOrdered, open]);

  useEffect(() => {
    if (expandedId !== null && !allOrdered.some((item) => item.id === expandedId)) {
      setExpandedId(null);
    }
  }, [allOrdered, expandedId]);

  useEffect(() => {
    if (!open || runningCount <= 0) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [open, runningCount]);

  useEffect(() => {
    setStopAllNotice("");
    setCompletedOpen(false);
    setExpandedId(null);
  }, [sessionId]);

  if (subagents.length === 0) return null;

  const hasAttention = attentionItems.length > 0;
  const visibleItems =
    hasAttention && !completedOpen ? attentionItems : allOrdered;
  const canControl = Boolean(sessionId);

  const handleStopAll = async () => {
    if (!canControl || stopAllBusy || runningControllableIds.length === 0) return;
    setStopAllBusy(true);
    setStopAllNotice("");
    try {
      const result = await stopAll(runningControllableIds);
      setStopAllNotice(
        result.interrupted > 0
          ? `已请求停止 ${result.interrupted} 个子会话…`
          : "没有可停止的运行中子会话。",
      );
    } catch (error) {
      setStopAllNotice(humanizeGatewayError(error));
    } finally {
      setStopAllBusy(false);
    }
  };

  const handleContinue = async (subagentId: string, text: string) => {
    const result = await continueSubagent(subagentId, text);
    if (result.status === "continued") {
      onSubagentContinued?.();
    }
    return result;
  };

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={s.capsule}
          data-testid="composer-subagent-capsule"
          data-tone={tone}
          data-open={open ? "true" : undefined}
          aria-label="本会话子会话"
          title="查看并控制本会话子会话"
        >
          <span className={s.subIconWrap} aria-hidden="true">
            <ChatSubsessionIcon size={16} />
          </span>
          {tone === "err" ? (
            <>
              <span>子会话</span>
              <span className={s.sep} aria-hidden="true">·</span>
              <span className={s.dot} data-tone="err" aria-hidden="true" />
              <span className={s.errText}>{failedCount} 异常</span>
              {runningCount > 0 ? (
                <>
                  <span className={s.sep} aria-hidden="true">·</span>
                  <span>{runningCount} 运行</span>
                </>
              ) : null}
            </>
          ) : tone === "run" ? (
            <>
              <span>子会话</span>
              <span className={s.sep} aria-hidden="true">·</span>
              <span className={s.dot} data-tone="run" data-pulse="true" aria-hidden="true" />
              <span className={s.runText}>{runningCount} 运行</span>
            </>
          ) : (
            <>
              <span>子会话</span>
              <span className={s.muted}>{subagents.length}</span>
            </>
          )}
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          className={s.popover}
          side="top"
          align="end"
          sideOffset={8}
          aria-label="本会话子会话"
          data-testid="composer-subagent-popover"
          onPointerDownOutside={(event) => {
            const target = event.target as HTMLElement | null;
            if (target?.closest?.('[data-testid="composer-peer-capsules"]')) {
              event.preventDefault();
            }
          }}
          onCloseAutoFocus={(event) => {
            if (shouldSuppressCloseAutoFocus?.()) event.preventDefault();
          }}
        >
          <div className={s.head}>
            <div className={s.headTitle}>
              <span className={s.subIconWrap} aria-hidden="true">
                <ChatSubsessionIcon size={16} />
              </span>
              <span>本会话子会话（{subagents.length}）</span>
              <span
                className={s.dot}
                data-tone={tone}
                data-pulse={tone === "run" ? "true" : undefined}
                aria-hidden="true"
              />
            </div>
            <div className={s.headActions}>
              {canControl && runningControllableIds.length >= 1 ? (
                <button
                  type="button"
                  className={`${s.miniBtn} ${s.miniBtnDanger}`}
                  disabled={stopAllBusy}
                  onClick={() => void handleStopAll()}
                >
                  {stopAllBusy ? "停止中…" : "全部停止"}
                </button>
              ) : null}
              <button
                type="button"
                className={s.miniBtn}
                onClick={() => onOpenChange(false)}
              >
                收起
              </button>
            </div>
          </div>

          <div className={s.list}>
            {visibleItems.map((item) => (
              <SubagentPopoverItem
                key={item.id}
                item={item}
                expanded={expandedId === item.id}
                now={now}
                canControl={canControl}
                onToggle={() => setExpandedId((cur) => (cur === item.id ? null : item.id))}
                onSteer={steer}
                onStop={stop}
                onContinue={handleContinue}
                onOpenDetail={() => {
                  onOpenChange(false);
                  onOpenSubagentDetail?.(item.id);
                }}
              />
            ))}

            {hasAttention && completedItems.length > 0 ? (
              <button
                type="button"
                className={s.foldBtn}
                data-testid="subagent-popover-completed-toggle"
                aria-expanded={completedOpen}
                onClick={() => setCompletedOpen((prev) => !prev)}
              >
                <span>
                  {completedOpen
                    ? "收起已完成子任务"
                    : `已完成 (${completedItems.length})`}
                </span>
                <span aria-hidden="true">{completedOpen ? "▴" : "▾"}</span>
              </button>
            ) : null}
          </div>

          <div className={s.foot}>
            <span role={stopAllNotice ? "status" : undefined}>
              {stopAllNotice || "点击「打开完整对话」进入详细视图"}
            </span>
            <span className={s.footKbd}>Esc 关闭</span>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
