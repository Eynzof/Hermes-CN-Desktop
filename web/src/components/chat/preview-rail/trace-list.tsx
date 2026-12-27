import { useEffect, useRef, useState } from "react";
import { NavExternalIcon } from "@hermes/icons";
import { Collapsible, CollapsibleChevron } from "@/components/ui/collapsible";
import { formatDurationMs, formatTokens } from "@/lib/format";
import type { TraceSessionView, TraceSpan, TraceTurnView } from "@/lib/trace-model";
import s from "./trace-tab.module.css";

export interface TraceListProps {
  view: TraceSessionView;
  filteredSpans: readonly TraceSpan[];
  selectedSpanId: string | null;
  focusedTurn?: number | null;
  onFocusTurn?: (turnIndex: number | null) => void;
  compact: boolean;
  onSelectSpan: (spanId: string) => void;
  onOpenSubagents?: () => void;
}

export function spanTone(span: TraceSpan): "sys" | "user" | "input" | "model" | "tool" | "sub" | "err" {
  if (span.status === "error") return "err";
  if (span.kind === "context_inject") return span.contextSubtype === "system_prompt" ? "sys" : "input";
  if (span.kind === "user") return "user";
  if (span.kind === "generation") return "model";
  if (span.kind === "tool") return "tool";
  if (span.kind === "subagent") return "sub";
  return "sys";
}

function rowRightMetric(span: TraceSpan): string {
  if (span.kind === "context_inject" && span.tokensTotal !== undefined) {
    return formatTokens(span.tokensTotal);
  }
  if (span.kind === "user" && span.durationMs === 0) {
    return "0.0s";
  }
  return formatDurationMs(span.durationMs);
}

function SpanRowButton({
  span,
  selected,
  maxDurationMs,
  onSelect,
}: {
  span: TraceSpan;
  selected: boolean;
  maxDurationMs: number;
  onSelect: (spanId: string) => void;
}) {
  const tone = spanTone(span);
  const sparkPct =
    maxDurationMs > 0 && span.durationMs > 0
      ? Math.max(8, Math.min(100, Math.round((span.durationMs / maxDurationMs) * 100)))
      : 0;
  const showStrongPrefix = span.kind === "tool" || span.kind === "subagent";
  const prefix = showStrongPrefix ? (span.toolName ?? span.name) : undefined;
  const restSummary =
    prefix && span.summary.startsWith(prefix)
      ? span.summary.slice(prefix.length).trim()
      : span.summary;

  return (
    <button
      type="button"
      className={s.spanRow}
      data-span-id={span.spanId}
      data-kind={span.kind}
      data-selected={selected ? "true" : undefined}
      aria-selected={selected}
      style={span.depth > 0 ? { paddingLeft: 8 + span.depth * 16 } : undefined}
      onClick={() => onSelect(span.spanId)}
    >
      {span.depth > 0 ? <span className={s.treeBranch} aria-hidden="true" /> : null}
      <span className={s.statusDot} data-tone={tone} aria-hidden="true" />
      <span className={s.rolePill} data-tone={tone}>
        {span.badgeLabel}
      </span>
      <span className={s.rowSummary} title={span.summary}>
        {prefix ? <span className={s.rowSummaryStrong}>{prefix}</span> : null}
        {restSummary}
      </span>
      <span className={s.rowSpark} aria-hidden="true">
        {sparkPct > 0 ? (
          <span className={s.rowSparkFill} data-tone={tone} style={{ width: `${sparkPct}%` }} />
        ) : null}
      </span>
      <span className={s.rowMetric}>{rowRightMetric(span)}</span>
    </button>
  );
}

function formatTurnHeaderMeta(turn: TraceTurnView): string {
  const parts = [`${turn.stepCount} 步`];
  if (turn.durationMs > 0) parts.push(formatDurationMs(turn.durationMs));
  if (turn.cacheHitPct !== undefined) parts.push(`缓存 ${Math.round(turn.cacheHitPct)}%`);
  else if (turn.timingEstimated) parts.push("估算");
  return parts.join(" · ");
}

export function TraceList({
  view,
  filteredSpans,
  selectedSpanId,
  focusedTurn = null,
  onFocusTurn,
  compact,
  onSelectSpan,
  onOpenSubagents,
}: TraceListProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [collapsedTurns, setCollapsedTurns] = useState<Set<number>>(() => new Set());

  const toggleTurn = (turnIndex: number) => {
    setCollapsedTurns((prev) => {
      const next = new Set(prev);
      if (next.has(turnIndex)) next.delete(turnIndex);
      else next.add(turnIndex);
      return next;
    });
  };

  useEffect(() => {
    if (!selectedSpanId || !scrollRef.current) return;
    const escaped =
      typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(selectedSpanId)
        : selectedSpanId.replace(/"/g, '\\"');
    const row = scrollRef.current.querySelector<HTMLElement>(`[data-span-id="${escaped}"]`);
    if (row && typeof row.scrollIntoView === "function") {
      row.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [selectedSpanId]);

  const maxDurationMs = filteredSpans.reduce((max, s) => Math.max(max, s.durationMs), 0);
  const systemRows = filteredSpans.filter((span) => span.turnIndex === 0);
  const turnMap = new Map<number, TraceSpan[]>();
  for (const span of filteredSpans) {
    if (span.turnIndex <= 0) continue;
    const bucket = turnMap.get(span.turnIndex);
    if (bucket) bucket.push(span);
    else turnMap.set(span.turnIndex, [span]);
  }
  const turnByIndex = new Map(view.turns.map((t) => [t.turnIndex, t]));

  return (
    <div className={s.listPane} data-compact={compact ? "true" : undefined} data-testid="trace-list-pane">
      <div ref={scrollRef} className={s.listScroll} role="listbox" aria-label="会话执行轨迹列表">
        {filteredSpans.length === 0 ? (
          <div className={s.emptyPane}>
            <span>当前过滤条件下没有匹配的轨迹节点。</span>
          </div>
        ) : (
          <>
            {systemRows.map((span) => (
              <SpanRowButton
                key={span.spanId}
                span={span}
                selected={span.spanId === selectedSpanId}
                maxDurationMs={maxDurationMs}
                onSelect={onSelectSpan}
              />
            ))}

            {[...turnMap.entries()]
              .sort(([a], [b]) => a - b)
              .map(([tIdx, rows]) => {
                const turnInfo = turnByIndex.get(tIdx);
                const turnOpen = !collapsedTurns.has(tIdx);
                const isFocused = focusedTurn === tIdx;
                return (
                  <div key={`turn-${tIdx}`} data-testid={`trace-turn-group-${tIdx}`}>
                    <div className={s.turnHeaderRow} data-focused={isFocused ? "true" : undefined}>
                      <button
                        type="button"
                        className={s.turnHeader}
                        aria-expanded={turnOpen}
                        onClick={() => toggleTurn(tIdx)}
                      >
                        <span className={s.turnTitleGroup}>
                          <CollapsibleChevron open={turnOpen} size={12} />
                          <span className={s.turnTitle}>第 {tIdx} 轮</span>
                        </span>
                        <span className={s.turnMeta}>
                          {turnInfo ? formatTurnHeaderMeta(turnInfo) : `${rows.length} 步`}
                        </span>
                      </button>
                      {view.turns.length > 1 && onFocusTurn ? (
                        <button
                          type="button"
                          className={s.turnFocusBtn}
                          data-active={isFocused ? "true" : undefined}
                          aria-pressed={isFocused}
                          data-testid={`trace-focus-turn-${tIdx}`}
                          title={isFocused ? "恢复查看全部轮次" : `在瀑布图中聚焦第 ${tIdx} 轮`}
                          onClick={() => onFocusTurn(isFocused ? null : tIdx)}
                        >
                          {isFocused ? "已聚焦" : "聚焦"}
                        </button>
                      ) : null}
                    </div>
                    <Collapsible open={turnOpen}>
                      {rows.map((span) => (
                        <SpanRowButton
                          key={span.spanId}
                          span={span}
                          selected={span.spanId === selectedSpanId}
                          maxDurationMs={maxDurationMs}
                          onSelect={onSelectSpan}
                        />
                      ))}
                    </Collapsible>
                  </div>
                );
              })}
          </>
        )}
      </div>

      <div className={s.listFooter}>
        <span className={s.mono}>trace_spans · OTel GenAI 兼容</span>
        {onOpenSubagents ? (
          <button
            type="button"
            className={s.consoleLinkBtn}
            data-testid="trace-open-subagents-footer"
            onClick={onOpenSubagents}
          >
            <span>前往子 Agent 控制台</span>
            <NavExternalIcon size={12} aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </div>
  );
}
