import { useEffect, useRef, useState, type ReactNode } from "react";
import type { SessionSwarmMode, SubagentInterruptAllResult } from "@hermes/protocol";
import { Button } from "@hermes/shared-ui";
import { formatTokens } from "@/lib/format";
import { humanizeGatewayError } from "@/lib/gateway-result";
import type { CliDelegationEntry } from "@/stores/cli-delegations";
import type { SubagentAggregateTone, SubagentProgress } from "@/stores/subagents";
import { cliTokenTotal } from "./subagent-card-parts";
import type { SessionSwarmModeController } from "./use-session-swarm-mode";
import panelStyles from "./subagent-panel.module.css";
import s from "./subagent-swarm-bar.module.css";

export function formatSubagentSummaryText(
  flat: readonly SubagentProgress[],
  cliDelegations: readonly CliDelegationEntry[],
  active: number,
): string {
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
  const parts = [
    active > 0 ? `运行中 ${active}` : "",
    completedCount > 0 ? `已完成 ${completedCount}` : "",
    failed > 0 ? `失败 ${failed}` : "",
    tokens > 0 ? `${formatTokens(tokens)} tok` : "",
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : `${flat.length + cliDelegations.length} 个子 Agent`;
}

const SWARM_MODE_OPTIONS: ReadonlyArray<{ value: SessionSwarmMode; label: string }> = [
  { value: "off", label: "关闭" },
  { value: "swarm", label: "Swarm" },
  { value: "zerg", label: "Zerg" },
];

export function SwarmModeBar({ swarmMode }: { swarmMode: SessionSwarmModeController }) {
  const caption = swarmMode.notice
    ? { text: swarmMode.notice, tone: "neutral" as const, isNotice: true }
    : swarmMode.mode === "swarm"
      ? { text: "主动拆分独立子任务并行委派", tone: "neutral" as const, isNotice: false }
      : swarmMode.mode === "zerg"
        ? { text: "高并发多波次编队 · Token 消耗较高", tone: "warn" as const, isNotice: false }
        : null;

  return (
    <div className={s.swarmBar} data-testid="subagent-swarm-mode-bar">
      <div className={s.swarmRow}>
        <span className={s.swarmLabel}>蜂群模式</span>
        <div
          className={s.swarmSegmented}
          role="radiogroup"
          aria-label="蜂群模式"
        >
          {SWARM_MODE_OPTIONS.map((option) => {
            const selected = swarmMode.mode === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={selected}
                className={s.swarmOption}
                data-mode={option.value}
                disabled={swarmMode.busy || swarmMode.unsupported}
                onClick={() => {
                  if (!selected) void swarmMode.setMode(option.value);
                }}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>
      {caption ? (
        <p
          className={s.swarmCaption}
          data-tone={caption.tone === "warn" ? "warn" : undefined}
          role={caption.isNotice ? "status" : undefined}
        >
          {caption.text}
        </p>
      ) : null}
    </div>
  );
}

export interface SubagentSummaryBarProps {
  sessionId?: string;
  aggregateTone: SubagentAggregateTone;
  toneBadge: ReactNode;
  summaryText: string;
  runningControllableIds: readonly string[];
  onStopAll?: (runningIds: string[]) => Promise<SubagentInterruptAllResult>;
  canClear: boolean;
  onClearFinished?: () => void;
}

export function SubagentSummaryBar({
  sessionId,
  aggregateTone,
  toneBadge,
  summaryText,
  runningControllableIds,
  onStopAll,
  canClear,
  onClearFinished,
}: SubagentSummaryBarProps) {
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

  const canStopAll = Boolean(onStopAll) && runningControllableIds.length > 0;

  const handleStopAll = async () => {
    if (!onStopAll || stopAllPending || runningControllableIds.length === 0) return;
    const reqGen = ++stopAllGenRef.current;
    const targetSessionId = sessionId;
    setStopAllPending(true);
    setStopAllNotice(null);
    try {
      const result = await onStopAll([...runningControllableIds]);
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
    <div className={s.summaryWrap} data-aggregate-tone={aggregateTone}>
      <div className={s.summaryRow}>
        <div className={panelStyles.summaryLead}>
          {toneBadge}
          <p className={panelStyles.summaryText}>{summaryText}</p>
        </div>
        {canStopAll || canClear ? (
          <div className={s.summaryActions}>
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
                className={panelStyles.clearFinished}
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
        <p className={s.summaryNotice} role="status">
          {stopAllNotice.text}
        </p>
      ) : null}
    </div>
  );
}

export { s as subagentSwarmStyles };
