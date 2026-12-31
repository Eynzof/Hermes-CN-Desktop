import { useEffect, useState } from "react";
import {
  ChatSearchIcon,
  CtrlCloseIcon,
  DocDownloadIcon,
  SysClockIcon,
} from "@hermes/icons";
import { formatCostUsd, formatDurationMs, formatTokens } from "@/lib/format";
import {
  computeWaterfallLayout,
  downloadTraceJson,
  type TraceRoleFilter,
  type TraceSessionView,
  type TraceViewMode,
} from "@/lib/trace-model";
import s from "./trace-tab.module.css";

export type TraceSubView = "trace" | "logs";

export interface TraceWaterfallProps {
  view: TraceSessionView;
  subView: TraceSubView;
  onSubViewChange: (next: TraceSubView) => void;
  viewMode: TraceViewMode;
  onViewModeChange: (next: TraceViewMode) => void;
  focusedTurn: number | null;
  onFocusedTurnChange: (turn: number | null) => void;
  roleFilter: TraceRoleFilter;
  onRoleFilterChange: (next: TraceRoleFilter) => void;
  searchQuery: string;
  onSearchQueryChange: (next: string) => void;
  selectedSpanId: string | null;
  visibleSpanIds: ReadonlySet<string>;
  isWide: boolean;
  onSelectSpan: (spanId: string) => void;
}

const VIEW_MODES: Array<{ id: TraceViewMode; label: string; icon?: boolean }> = [
  { id: "duration", label: "时长", icon: true },
  { id: "turn", label: "轮次" },
  { id: "call", label: "调用" },
  { id: "subagent", label: "子调用" },
];

export function TraceTopBar({
  view,
  subView,
  onSubViewChange,
  isWide,
}: Pick<TraceWaterfallProps, "view" | "subView" | "onSubViewChange" | "isWide">) {
  const { kpi } = view;
  const hasSpans = view.spans.length > 0;
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  useEffect(() => {
    setExportError(null);
  }, [view.sessionId]);

  const handleExport = async () => {
    if (exporting || !hasSpans) return;
    setExporting(true);
    setExportError(null);
    try {
      await downloadTraceJson(view);
    } catch (error) {
      setExportError(
        `导出失败：${error instanceof Error && error.message ? error.message : String(error || "请重试")}`,
      );
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className={s.topBar} data-testid="trace-top-bar">
      <div className={s.kpiCluster} aria-label="会话轨迹汇总">
        <span className={s.kpiStrong}>
          {kpi.turnCount} 轮 {kpi.stepCount} 步
          {isWide && kpi.substepCount > 0 ? `（含 ${kpi.substepCount} 子步）` : ""}
        </span>
        {kpi.totalDurationMs > 0 ? (
          <>
            <span className={s.kpiDot}>·</span>
            <span>{formatDurationMs(kpi.totalDurationMs)}</span>
          </>
        ) : null}
        {kpi.timingEstimated ? (
          <span className={s.kpiEstPill} title="历史会话缺少精确毫秒耗时，已由相邻时间戳估算">
            估算
          </span>
        ) : null}
        {kpi.totalTokens !== undefined ? (
          <>
            <span className={s.kpiDot}>·</span>
            <span>{formatTokens(kpi.totalTokens)} tok</span>
          </>
        ) : null}
        {kpi.cacheHitPct !== undefined ? (
          <span className={s.kpiCachePill} data-testid="trace-cache-pill">
            {isWide ? `缓存命中 ${kpi.cacheHitPct}%` : `缓存 ${Math.round(kpi.cacheHitPct)}%`}
          </span>
        ) : null}
        {isWide && kpi.totalCostUsd !== undefined ? (
          <>
            <span className={s.kpiDot}>·</span>
            <span>{formatCostUsd(kpi.totalCostUsd)}</span>
          </>
        ) : null}
      </div>

      <div className={s.topActions}>
        <div className={s.subSwitch} role="tablist" aria-label="轨迹与进程日志切换">
          <button
            type="button"
            role="tab"
            aria-selected={subView === "trace"}
            data-active={subView === "trace" ? "true" : undefined}
            className={s.subSwitchBtn}
            data-testid="trace-subview-trace"
            onClick={() => onSubViewChange("trace")}
          >
            会话轨迹
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subView === "logs"}
            data-active={subView === "logs" ? "true" : undefined}
            className={s.subSwitchBtn}
            data-testid="trace-subview-logs"
            onClick={() => onSubViewChange("logs")}
          >
            进程日志
          </button>
        </div>

        {subView === "trace" ? (
          <button
            type="button"
            className={s.exportBtn}
            disabled={!hasSpans || exporting}
            title="导出 OTLP / Langfuse JSON"
            aria-label="导出 OTLP / JSON"
            data-testid="trace-export-btn"
            onClick={() => void handleExport()}
          >
            <DocDownloadIcon size={12} aria-hidden="true" />
            <span className={s.exportLabel}>{exporting ? "导出中…" : "导出 OTLP / JSON"}</span>
          </button>
        ) : null}
      </div>

      {exportError ? (
        <div className={s.exportErrorBar} role="alert" data-testid="trace-export-error">
          <span>{exportError}</span>
          <button
            type="button"
            className={s.searchClear}
            aria-label="关闭导出错误提示"
            onClick={() => setExportError(null)}
          >
            <CtrlCloseIcon size={12} aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function TraceWaterfall({
  view,
  viewMode,
  onViewModeChange,
  focusedTurn,
  onFocusedTurnChange,
  roleFilter,
  onRoleFilterChange,
  searchQuery,
  onSearchQueryChange,
  selectedSpanId,
  visibleSpanIds,
  isWide,
  onSelectSpan,
}: Omit<TraceWaterfallProps, "subView" | "onSubViewChange">) {
  const layout = computeWaterfallLayout(view, viewMode, isWide, visibleSpanIds, focusedTurn);
  const selectedSpan = selectedSpanId ? view.spanById[selectedSpanId] : undefined;
  const lastTurn = view.turns.length > 0 ? view.turns[view.turns.length - 1]!.turnIndex : 1;
  const activeTurn =
    focusedTurn ?? (selectedSpan && selectedSpan.turnIndex > 0 ? selectedSpan.turnIndex : lastTurn);
  const showTurnScope = view.turns.length > 1 || focusedTurn !== null;
  const gapCount = layout.breaks?.length ?? 0;
  const foldedIdleMs = layout.foldedIdleMs ?? 0;
  const rolePills: Array<{ id: TraceRoleFilter; label: string; count: number }> = [
    { id: "all", label: "全部", count: view.roleCounts.all },
    { id: "context", label: isWide ? "系统/上下文" : "上下文", count: view.roleCounts.context },
    { id: "model", label: "模型", count: view.roleCounts.model },
    { id: "tool", label: "工具", count: view.roleCounts.tool },
    { id: "subagent", label: "子调用", count: view.roleCounts.subagent },
  ];

  return (
    <div className={s.waterfallSection}>
      <div className={s.waterfallCard} data-testid="trace-waterfall">
        <div className={s.waterfallHead}>
          <div className={s.modeTabs} role="tablist" aria-label="瀑布图视角">
            {VIEW_MODES.map((mode) => (
              <button
                key={mode.id}
                type="button"
                role="tab"
                aria-selected={viewMode === mode.id}
                data-active={viewMode === mode.id ? "true" : undefined}
                className={s.modeBtn}
                data-testid={`trace-mode-${mode.id}`}
                onClick={() => onViewModeChange(mode.id)}
              >
                {mode.icon ? <SysClockIcon size={12} aria-hidden="true" /> : null}
                <span>{mode.label}</span>
              </button>
            ))}
          </div>

          {gapCount > 0 || showTurnScope ? (
            <div className={s.waterfallControls}>
              {gapCount > 0 ? (
                <span
                  className={s.gapBadge}
                  data-testid="trace-folded-gaps-badge"
                  title={`已折叠 ${gapCount} 处长空闲间隔（共 ${formatDurationMs(foldedIdleMs)}），横轴展示活跃执行时间`}
                >
                  已折叠 {gapCount} 处空闲{isWide && foldedIdleMs > 0 ? ` · ${formatDurationMs(foldedIdleMs)}` : ""}
                </span>
              ) : null}

              {showTurnScope ? (
                <div className={s.scopeToggle} role="group" aria-label="瀑布图轮次范围" data-testid="trace-turn-scope">
                  <button
                    type="button"
                    className={s.scopeBtn}
                    data-active={focusedTurn === null ? "true" : undefined}
                    aria-pressed={focusedTurn === null}
                    data-testid="trace-scope-all"
                    onClick={() => onFocusedTurnChange(null)}
                  >
                    全部轮次
                  </button>
                  <button
                    type="button"
                    className={s.scopeBtn}
                    data-active={focusedTurn !== null ? "true" : undefined}
                    aria-pressed={focusedTurn !== null}
                    data-testid="trace-scope-current"
                    onClick={() => onFocusedTurnChange(activeTurn)}
                  >
                    当前第 {activeTurn} 轮
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className={s.axisRow} aria-hidden="true">
          <span />
          <div className={s.axisTrack}>
            {layout.ticks.map((tick, idx) => (
              <span
                key={`${tick.label}-${idx}`}
                className={s.axisTick}
                data-edge={idx === 0 ? "start" : idx === layout.ticks.length - 1 ? "end" : undefined}
                style={{ left: `${tick.pct}%` }}
              >
                {tick.label}
              </span>
            ))}
          </div>
        </div>

        <div className={s.lanesWrap}>
          {layout.lanes.map((lane) => {
            const laneBars = layout.bars.filter((bar) => bar.visualLane === lane.id);
            return (
              <div key={lane.id} className={s.laneRow} data-testid={`trace-lane-${lane.id}`}>
                <span className={s.laneLabel}>{lane.label}</span>
                <div className={s.laneTrack}>
                  {layout.breaks?.map((brk, idx) => (
                    <span
                      key={`brk-${idx}`}
                      className={s.gapBreak}
                      style={{ left: `${brk.pct}%` }}
                      title={`已折叠空闲间隔 ${formatDurationMs(brk.gapMs)}`}
                      aria-hidden="true"
                    />
                  ))}
                  {laneBars.map((bar) => {
                    const selected = bar.spanId === selectedSpanId;
                    const durText = bar.durationMs > 0 ? formatDurationMs(bar.durationMs) : "0ms";
                    return (
                      <button
                        key={bar.spanId}
                        type="button"
                        className={s.barBtn}
                        data-span-id={bar.spanId}
                        data-lane={bar.lane}
                        data-status={bar.status}
                        data-selected={selected ? "true" : undefined}
                        aria-label={`定位 ${bar.label}（${durText}${bar.timingEstimated ? "，估算" : ""}）`}
                        title={`${bar.label} · ${durText}${bar.timingEstimated ? "（估算）" : ""}`}
                        style={{ left: `${bar.leftPct}%`, width: `${bar.widthPct}%` }}
                        onClick={() => onSelectSpan(bar.spanId)}
                      >
                        {bar.ttftPct > 0 && bar.widthPct >= 3 ? (
                          <span className={s.barTtftSegment} style={{ width: `${bar.ttftPct}%` }} />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className={s.filterBar}>
        <div className={s.pillGroup} role="group" aria-label="按角色过滤轨迹">
          {rolePills.map((pill) => (
            <button
              key={pill.id}
              type="button"
              className={s.filterPill}
              data-active={roleFilter === pill.id ? "true" : undefined}
              aria-pressed={roleFilter === pill.id}
              data-testid={`trace-filter-${pill.id}`}
              onClick={() => onRoleFilterChange(pill.id)}
            >
              <span>{pill.label}</span>
              <span className={s.pillCount}>{pill.count}</span>
            </button>
          ))}
        </div>

        <label className={s.searchWrap}>
          <ChatSearchIcon size={12} aria-hidden="true" />
          <input
            type="text"
            className={s.searchInput}
            value={searchQuery}
            onChange={(e) => onSearchQueryChange(e.target.value)}
            placeholder={isWide ? "过滤 span、工具名或内容…" : "搜索…"}
            aria-label="搜索轨迹"
            data-testid="trace-search-input"
          />
          {searchQuery ? (
            <button
              type="button"
              className={s.searchClear}
              aria-label="清空搜索"
              onClick={() => onSearchQueryChange("")}
            >
              <CtrlCloseIcon size={12} aria-hidden="true" />
            </button>
          ) : null}
        </label>
      </div>
    </div>
  );
}
