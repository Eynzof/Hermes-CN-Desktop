import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useContextInventory, type ContextInspector } from "@/hooks/use-context-inventory";
import {
  buildTraceSessionView,
  filterTraceSpans,
  findLastItem,
  type TraceRoleFilter,
  type TraceViewMode,
} from "@/lib/trace-model";
import { LogsTab } from "./logs-tab";
import type { PreviewRailTraceTabProps } from "./trace-context";
import { TraceInspector } from "./trace-inspector";
import { TraceList } from "./trace-list";
import { TraceTopBar, TraceWaterfall, type TraceSubView } from "./trace-waterfall";
import s from "./trace-tab.module.css";

const EMPTY_INSPECTOR: ContextInspector = {
  key: "trace-noop",
  resolveSession: async () => null,
};

export interface TraceTabComponentProps extends PreviewRailTraceTabProps {
  /** Driven by PreviewRail width (>= 700px) so 4th lane & split defaults stay synced. */
  isWide?: boolean;
}

export function TraceTab({
  sessionId,
  gatewaySessionId,
  ownerProfile,
  rawMessages,
  runtimeMessages,
  chatMessages,
  turnStats,
  sessionDetail,
  sessionUsage,
  contextInspector,
  subagents,
  cliDelegations,
  isLiveSession,
  runtimeIsBusy = false,
  turnStartedAt,
  turnFirstTokenAt,
  focusRequest,
  onJumpToMessage,
  onOpenSubagents,
  isWide = false,
}: TraceTabComponentProps) {
  const [subView, setSubView] = useState<TraceSubView>("trace");
  const [viewMode, setViewMode] = useState<TraceViewMode>("duration");
  const [focusedTurn, setFocusedTurn] = useState<number | null>(null);
  const [roleFilter, setRoleFilter] = useState<TraceRoleFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedSpanId, setSelectedSpanId] = useState<string | null>(null);
  const [narrowInspectorOpen, setNarrowInspectorOpen] = useState(true);
  const userSelectedRef = useRef(false);

  const inventoryQuery = useContextInventory(
    contextInspector ?? EMPTY_INSPECTOR,
    Boolean(contextInspector) && subView === "trace",
    runtimeIsBusy,
  );
  const contextInventory =
    inventoryQuery.state?.status === "ready" ? inventoryQuery.state.data : null;
  const resolvedGatewaySessionId =
    gatewaySessionId ?? (inventoryQuery.state?.status === "ready" ? inventoryQuery.state.sessionId : undefined);

  const view = useMemo(
    () =>
      buildTraceSessionView({
        sessionId,
        rawMessages,
        runtimeMessages,
        chatMessages,
        turnStats,
        sessionDetail,
        sessionUsage,
        contextInventory,
        subagents,
        cliDelegations,
        isLiveSession,
        runtimeIsBusy,
        turnStartedAt,
        turnFirstTokenAt,
      }),
    [
      chatMessages,
      cliDelegations,
      contextInventory,
      isLiveSession,
      rawMessages,
      runtimeIsBusy,
      runtimeMessages,
      sessionDetail,
      sessionId,
      sessionUsage,
      subagents,
      turnFirstTokenAt,
      turnStartedAt,
      turnStats,
    ],
  );

  const filteredSpans = useMemo(
    () => filterTraceSpans(view.spans, roleFilter, searchQuery),
    [roleFilter, searchQuery, view.spans],
  );
  const visibleSpanIds = useMemo(() => new Set(filteredSpans.map((span) => span.spanId)), [filteredSpans]);

  // Reset transient filters when switching sessions
  useEffect(() => {
    setRoleFilter("all");
    setSearchQuery("");
    setFocusedTurn(null);
    setSelectedSpanId(null);
    userSelectedRef.current = false;
  }, [sessionId]);

  // Ensure a valid default selection (prefer first tool or generation span;
  // upgrade automatically from system-prompt placeholder once turn spans load)
  useEffect(() => {
    const current = selectedSpanId ? view.spanById[selectedSpanId] : undefined;
    const preferred =
      view.spans.find((sp) => sp.kind === "tool") ??
      view.spans.find((sp) => sp.kind === "generation") ??
      view.spans[0] ??
      null;
    if (!current) {
      if (preferred) setSelectedSpanId(preferred.spanId);
      return;
    }
    if (!userSelectedRef.current && current.turnIndex === 0 && preferred && preferred.turnIndex > 0) {
      setSelectedSpanId(preferred.spanId);
    }
  }, [selectedSpanId, view.spanById, view.spans]);

  // Handle external focus requests (e.g., MessageStatsFooter "查看本轮轨迹 →")
  useEffect(() => {
    if (!focusRequest) return;
    setSubView("trace");
    setRoleFilter("all");
    setSearchQuery("");
    let target = focusRequest.spanId ? view.spanById[focusRequest.spanId] : undefined;
    if (!target && focusRequest.messageId) {
      target =
        findLastItem(view.spans, (sp) => sp.messageId === focusRequest.messageId && sp.kind === "generation") ??
        view.spans.find((sp) => sp.messageId === focusRequest.messageId);
      if (!target && chatMessages?.length) {
        const idx = chatMessages.findIndex((m) => m.id === focusRequest.messageId);
        if (idx >= 0) {
          let turnNum = 0;
          for (let i = 0; i <= idx; i += 1) {
            if (chatMessages[i]!.role === "user") turnNum += 1;
          }
          const resolvedTurn = Math.max(1, turnNum);
          target =
            findLastItem(view.spans, (sp) => sp.turnIndex === resolvedTurn && sp.kind === "generation") ??
            view.spans.find((sp) => sp.turnIndex === resolvedTurn);
        }
      }
    }
    if (!target && focusRequest.turnIndex) {
      target =
        findLastItem(view.spans, (sp) => sp.turnIndex === focusRequest.turnIndex && sp.kind === "generation") ??
        view.spans.find((sp) => sp.turnIndex === focusRequest.turnIndex);
    }
    if (target) {
      userSelectedRef.current = true;
      setSelectedSpanId(target.spanId);
      setNarrowInspectorOpen(true);
    }
  }, [chatMessages, focusRequest, view.spanById, view.spans]);

  const handleSelectSpan = useCallback((spanId: string) => {
    userSelectedRef.current = true;
    setSelectedSpanId(spanId);
    setNarrowInspectorOpen(true);
    const target = view.spanById[spanId];
    if (focusedTurn !== null && target && target.turnIndex > 0 && target.turnIndex !== focusedTurn) {
      setFocusedTurn(target.turnIndex);
    }
  }, [focusedTurn, view.spanById]);

  const handleToggleFocusTurn = useCallback(
    (turnIndex: number | null) => {
      setFocusedTurn(turnIndex);
      if (turnIndex !== null) {
        const current = selectedSpanId ? view.spanById[selectedSpanId] : undefined;
        if (!current || current.turnIndex !== turnIndex) {
          const firstInTurn =
            view.spans.find((sp) => sp.turnIndex === turnIndex && sp.kind === "tool") ??
            view.spans.find((sp) => sp.turnIndex === turnIndex);
          if (firstInTurn) {
            userSelectedRef.current = true;
            setSelectedSpanId(firstInTurn.spanId);
          }
        }
      }
    },
    [selectedSpanId, view.spanById, view.spans],
  );

  const selectedSpan = selectedSpanId ? view.spanById[selectedSpanId] ?? null : null;
  const selectedIndex = selectedSpan
    ? filteredSpans.findIndex((sp) => sp.spanId === selectedSpan.spanId)
    : -1;

  const selectPrev = useCallback(() => {
    if (selectedIndex > 0) {
      userSelectedRef.current = true;
      setSelectedSpanId(filteredSpans[selectedIndex - 1]!.spanId);
    }
  }, [filteredSpans, selectedIndex]);

  const selectNext = useCallback(() => {
    if (selectedIndex >= 0 && selectedIndex < filteredSpans.length - 1) {
      userSelectedRef.current = true;
      setSelectedSpanId(filteredSpans[selectedIndex + 1]!.spanId);
    }
  }, [filteredSpans, selectedIndex]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (subView !== "trace") return;
    const tag = (event.target as HTMLElement | null)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    if (event.key === "ArrowUp") {
      event.preventDefault();
      selectPrev();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      selectNext();
    }
  };

  const showInspector = Boolean(selectedSpan) && (isWide || narrowInspectorOpen);

  return (
    <div
      className={s.root}
      data-testid="preview-rail-trace-tab"
      data-wide={isWide ? "true" : undefined}
      onKeyDown={handleKeyDown}
    >
      <TraceTopBar
        view={view}
        subView={subView}
        onSubViewChange={setSubView}
        isWide={isWide}
      />

      {subView === "logs" ? (
        <div className={s.logsWrap} data-testid="trace-process-logs-pane">
          <LogsTab profile={ownerProfile} />
        </div>
      ) : view.spans.length === 0 ? (
        <div className={s.emptyPane} data-testid="trace-empty-state">
          <span>当前会话暂无可追踪的执行步骤。</span>
          <span>发送一条消息后，此处将实时展示泳道瀑布图、工具入参/Schema 与 Token 拆解。</span>
        </div>
      ) : (
        <>
          <TraceWaterfall
            view={view}
            viewMode={viewMode}
            onViewModeChange={setViewMode}
            focusedTurn={focusedTurn}
            onFocusedTurnChange={handleToggleFocusTurn}
            roleFilter={roleFilter}
            onRoleFilterChange={setRoleFilter}
            searchQuery={searchQuery}
            onSearchQueryChange={setSearchQuery}
            selectedSpanId={selectedSpan?.spanId ?? null}
            visibleSpanIds={visibleSpanIds}
            isWide={isWide}
            onSelectSpan={handleSelectSpan}
          />

          <div className={s.main}>
            <TraceList
              view={view}
              filteredSpans={filteredSpans}
              selectedSpanId={selectedSpan?.spanId ?? null}
              focusedTurn={focusedTurn}
              onFocusTurn={handleToggleFocusTurn}
              compact={!isWide && showInspector}
              onSelectSpan={handleSelectSpan}
              onOpenSubagents={onOpenSubagents}
            />

            {showInspector && selectedSpan ? (
              <TraceInspector
                view={view}
                span={selectedSpan}
                sessionId={sessionId}
                gatewaySessionId={resolvedGatewaySessionId}
                ownerProfile={ownerProfile}
                contextInventory={contextInventory}
                hasPrev={selectedIndex > 0}
                hasNext={selectedIndex >= 0 && selectedIndex < filteredSpans.length - 1}
                onPrev={selectPrev}
                onNext={selectNext}
                onBackToList={() => setNarrowInspectorOpen(false)}
                onSelectSpan={handleSelectSpan}
                onJumpToMessage={onJumpToMessage}
                onOpenSubagents={onOpenSubagents}
              />
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
