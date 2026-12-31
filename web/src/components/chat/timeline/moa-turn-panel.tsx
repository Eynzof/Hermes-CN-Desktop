import { useEffect, useMemo, useState } from "react";
import {
  CtrlCheckIcon,
  CtrlChevronRightIcon,
  DocTreeIcon,
  ModelBrandIcon,
  SysWarnIcon,
  resolveModelBrand,
} from "@hermes/icons";
import type { MoaTurnMetadata } from "@hermes/protocol";
import { Collapsible, CollapsibleChevron } from "@/components/ui/collapsible";
import { CopyButton } from "@/components/ui/copy-button";
import { formatElapsedTimer, formatTokens } from "@/lib/format";
import { formatMoaReferencePosition, parseMoaSlotLabel } from "@/lib/moa-display";
import type { AssistantTurnBlock } from "@/stores/chat";
import { MessageText } from "../message-text";
import s from "./moa-turn-panel.module.css";

export type MoaReferenceBlockItem = Extract<AssistantTurnBlock, { type: "moa_reference" }>;

export interface MoaNormalizedSeat {
  key: string;
  index: number;
  count: number;
  label: string;
  provider: string;
  model: string;
  displayModel: string;
  reasoningEffort?: string | null;
  status: "pending" | "running" | "ok" | "failed" | "skipped";
  durationMs?: number;
  outputTokens?: number;
  text: string;
  error?: string;
}

export interface MoaTurnPanelProps {
  references: readonly MoaReferenceBlockItem[];
  meta?: MoaTurnMetadata;
  streaming: boolean;
  /** True when aggregator text or tool blocks have already started rendering after this panel. */
  hasAggregatorOutput?: boolean;
  turnStartedAt?: number;
  /** Optional default expanded state (primarily for tests & previews). */
  defaultExpanded?: boolean;
}

function formatDurationSeconds(ms: number | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return "";
  return `${(ms / 1000).toFixed(1)}s`;
}

function normalizeStatus(
  status: string | undefined,
  hasText: boolean,
  hasError: boolean,
): MoaNormalizedSeat["status"] {
  if (status === "failed" || hasError) return "failed";
  if (status === "skipped") return "skipped";
  if (status === "pending" || status === "running") return status;
  if (status === "ok" || hasText) return "ok";
  return "running";
}

function SeatBrandIcon({ model, provider }: { model: string; provider: string }) {
  const brand = resolveModelBrand({ model, provider });
  return <ModelBrandIcon brand={brand || "unknown"} size={12} aria-hidden="true" />;
}

export function buildNormalizedMoaSeats(
  references: readonly MoaReferenceBlockItem[],
  meta?: MoaTurnMetadata,
): MoaNormalizedSeat[] {
  const bySlotIndex = new Map<number, MoaNormalizedSeat>();
  const inferredCount = Math.max(
    meta?.refsTotal ?? 0,
    meta?.slots?.length ?? 0,
    ...references.map((r) => (typeof r.count === "number" && r.count > 0 ? Math.floor(r.count) : 0)),
    references.length,
  );
  const safeTotal = Math.max(1, inferredCount);

  for (const slot of meta?.slots ?? []) {
    const idx = Math.min(Math.max(1, Math.floor(slot.index)), safeTotal);
    const parsed = parseMoaSlotLabel(slot.label, slot.provider, slot.model);
    bySlotIndex.set(idx, {
      key: `seat-${idx}-${slot.label}`,
      index: idx,
      count: safeTotal,
      label: slot.label,
      provider: parsed.provider,
      model: parsed.model,
      displayModel: parsed.displayModel || slot.label,
      reasoningEffort: slot.reasoning_effort,
      status: normalizeStatus(slot.status, false, Boolean(slot.error)),
      durationMs: slot.duration_ms,
      outputTokens: slot.output_tokens,
      text: "",
      error: slot.error,
    });
  }

  references.forEach((ref, i) => {
    const rawIdx = typeof ref.index === "number" && Number.isFinite(ref.index) ? Math.floor(ref.index) : i + 1;
    const refCount =
      typeof ref.count === "number" && Number.isFinite(ref.count) && ref.count > 0
        ? Math.floor(ref.count)
        : safeTotal;
    const clampedIdx = Math.min(Math.max(1, rawIdx), Math.max(1, refCount));
    const existing = bySlotIndex.get(clampedIdx);
    const isCollisionWithDistinctSeat = Boolean(
      existing && existing.text && existing.label !== ref.label,
    );
    const matchedExisting = isCollisionWithDistinctSeat ? undefined : existing;
    const parsed = parseMoaSlotLabel(
      ref.label,
      ref.provider ?? matchedExisting?.provider,
      ref.model ?? matchedExisting?.model,
    );
    const status = normalizeStatus(
      ref.status ?? (matchedExisting?.status === "running" ? "ok" : matchedExisting?.status),
      Boolean(ref.text.trim()),
      Boolean(ref.error),
    );
    // Preserve sequential seats when legacy tests pass multiple blocks with distinct counts (e.g. 1/1 + 1/2).
    const mapKey = isCollisionWithDistinctSeat ? safeTotal + i + 1 : clampedIdx;
    bySlotIndex.set(mapKey, {
      key: `seat-${mapKey}-${ref.label}-${i}`,
      index: clampedIdx,
      count: Math.max(1, refCount),
      label: ref.label,
      provider: parsed.provider,
      model: parsed.model,
      displayModel: parsed.displayModel || ref.label,
      reasoningEffort: ref.reasoningEffort ?? matchedExisting?.reasoningEffort,
      status,
      durationMs: ref.durationMs ?? matchedExisting?.durationMs,
      outputTokens: ref.outputTokens ?? matchedExisting?.outputTokens,
      text: ref.text,
      error: ref.error ?? matchedExisting?.error,
    });
  });

  return Array.from(bySlotIndex.values()).sort((a, b) => a.index - b.index);
}

function SeatContentPane({ seat }: { seat: MoaNormalizedSeat }) {
  const posText = formatMoaReferencePosition(seat.index, seat.count).replace(/[（）]/g, "");
  const dur = formatDurationSeconds(seat.durationMs);
  const tok =
    typeof seat.outputTokens === "number" && seat.outputTokens > 0
      ? `${formatTokens(seat.outputTokens)} tok`
      : "";
  const statLine = [dur, tok].filter(Boolean).join(" · ");

  return (
    <div className={s.compareCol} data-testid={`moa-seat-pane-${seat.index}`}>
      <div className={s.seatPaneHeader}>
        <div className={s.seatIdentity}>
          {posText ? <span className={s.seatPosBadge}>{posText}</span> : null}
          <SeatBrandIcon model={seat.model} provider={seat.provider} />
          <span className={s.seatModel} title={seat.label}>
            {seat.displayModel}
          </span>
          {seat.reasoningEffort ? (
            <span className={s.seatEffort}>{seat.reasoningEffort}</span>
          ) : null}
        </div>
        <div className={s.seatPaneStats}>
          {statLine ? <span>{statLine}</span> : null}
          {seat.text ? (
            <CopyButton text={seat.text} showStatusIcon={false}>
              复制
            </CopyButton>
          ) : null}
        </div>
      </div>

      {seat.status === "failed" ? (
        <div className={s.seatDegradedBody} role="status">
          该参考席执行失败（已降级）{seat.error ? `：${seat.error}` : "。"}
        </div>
      ) : seat.status === "skipped" ? (
        <div className={s.seatDegradedBody} role="status">
          该参考席已跳过{seat.error ? `：${seat.error}` : "。"}
        </div>
      ) : (
        <div className={s.seatPaneBody}>
          <MessageText text={seat.text} />
        </div>
      )}
    </div>
  );
}

export function MoaTurnPanel({
  references,
  meta,
  streaming,
  hasAggregatorOutput = false,
  turnStartedAt,
  defaultExpanded = false,
}: MoaTurnPanelProps) {
  const seats = useMemo(() => buildNormalizedMoaSeats(references, meta), [references, meta]);
  const isLive = Boolean(
    streaming && !hasAggregatorOutput && meta?.phase !== "done",
  );

  const [expanded, setExpanded] = useState(defaultExpanded);
  const [viewMode, setViewMode] = useState<"compare" | "tabs">(() =>
    seats.length === 2 ? "compare" : "tabs",
  );
  const [activeTabIndex, setActiveTabIndex] = useState(0);
  const [livePreviewKey, setLivePreviewKey] = useState<string | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);

  const effectiveStartedAt = meta?.startedAt ?? turnStartedAt;
  useEffect(() => {
    if (!isLive || !effectiveStartedAt) return;
    setElapsedMs(Math.max(0, Date.now() - effectiveStartedAt));
    const timer = window.setInterval(() => {
      setElapsedMs(Math.max(0, Date.now() - effectiveStartedAt));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [effectiveStartedAt, isLive]);

  // Auto-adapt default view mode when seat count settles (2 -> compare, >=3 or 1 -> tabs).
  useEffect(() => {
    if (seats.length !== 2 && viewMode === "compare") {
      setViewMode("tabs");
    }
  }, [seats.length, viewMode]);

  const safeTabIndex = Math.min(Math.max(0, activeTabIndex), Math.max(0, seats.length - 1));

  const aggParsed = useMemo(
    () =>
      parseMoaSlotLabel(
        meta?.aggregator,
        meta?.aggregatorProvider,
        meta?.aggregatorModel,
      ),
    [meta?.aggregator, meta?.aggregatorModel, meta?.aggregatorProvider],
  );

  const knownTotalSeats = Math.max(meta?.refsTotal ?? 0, seats.length);
  const hasKnownTotal = knownTotalSeats > 0;
  const totalSeats = hasKnownTotal ? knownTotalSeats : 0;
  const doneSeats = Math.max(
    meta?.refsDone ?? 0,
    seats.filter((seat) => seat.status === "ok" || seat.status === "failed" || seat.status === "skipped").length,
  );
  const failedSeats = seats.filter((seat) => seat.status === "failed").length;
  const hasInspectableLiveSeat = seats.some(
    (seat) => seat.status === "ok" && Boolean(seat.text.trim()),
  );
  const hasCompletedSeatDetails = seats.some(
    (seat) => Boolean(seat.text.trim()) || seat.status === "failed" || seat.status === "skipped",
  );
  const completedSeatCount =
    seats.length > 0 ? seats.length : Math.max(meta?.refsTotal ?? 0, meta?.refsDone ?? 0);
  const completedDurationMs = useMemo(() => {
    if (meta?.startedAt && meta?.completedAt && meta.completedAt >= meta.startedAt) {
      return meta.completedAt - meta.startedAt;
    }
    const maxSeat = seats.reduce((max, seat) => Math.max(max, seat.durationMs ?? 0), 0);
    return maxSeat > 0 ? maxSeat : undefined;
  }, [meta?.completedAt, meta?.startedAt, seats]);

  if (seats.length === 0 && !meta) return null;

  const showCompletedPanel = seats.length > 0;
  const showAggregatorDivider =
    !isLive && hasAggregatorOutput && (seats.length > 0 || Boolean(aggParsed.displayModel) || completedSeatCount > 0);
  if (!isLive && !showCompletedPanel && !showAggregatorDivider) return null;

  const livePreviewSeat = livePreviewKey
    ? seats.find((seat) => seat.key === livePreviewKey && seat.text)
    : undefined;

  return (
    <div className={s.panelWrap} data-testid="moa-turn-panel" data-mode={isLive ? "live" : "completed"}>
      {isLive || showCompletedPanel ? (
        <div className={s.panel}>
          {isLive ? (
            <>
              <div className={s.liveHeader} role="status" aria-live="polite">
                <div className={s.liveHeaderLeft}>
                  <span className={s.runningDot} aria-hidden="true" />
                  <span className={s.liveTitle}>
                    {meta?.phase === "aggregating"
                      ? hasKnownTotal
                        ? `参考模型已完成 ${Math.min(doneSeats, totalSeats)}/${totalSeats}`
                        : "参考模型已完成，正在汇总"
                      : hasKnownTotal
                        ? `参考模型并行分析中 ${Math.min(doneSeats, totalSeats)}/${totalSeats} 已就绪`
                        : "参考模型并行分析中…"}
                  </span>
                  {hasInspectableLiveSeat && meta?.phase !== "aggregating" ? (
                    <span className={s.liveSub}>（点击已完成席位可提前查看）</span>
                  ) : null}
                </div>
                {effectiveStartedAt ? (
                  <span className={s.liveTimer}>{formatElapsedTimer(elapsedMs)}</span>
                ) : null}
              </div>

            {seats.length > 0 ? (
              <div className={s.liveGrid} data-count={seats.length}>
                {seats.map((seat) => {
                  const posText = formatMoaReferencePosition(seat.index, seat.count).replace(/[（）]/g, "");
                  const isOk = seat.status === "ok";
                  const isFailed = seat.status === "failed";
                  const isSkipped = seat.status === "skipped";
                  const canInspect = isOk && Boolean(seat.text);
                  const dur = formatDurationSeconds(seat.durationMs);
                  const tok =
                    typeof seat.outputTokens === "number" && seat.outputTokens > 0
                      ? `${formatTokens(seat.outputTokens)} tok`
                      : "";
                  const metricText = [dur, tok].filter(Boolean).join(" · ");
                  const isPreviewOpen = livePreviewKey === seat.key;

                  return (
                    <div
                      key={seat.key}
                      className={s.seatCard}
                      data-status={seat.status}
                      data-clickable={canInspect ? "true" : undefined}
                      data-testid={`moa-live-seat-${seat.index}`}
                      onClick={
                        canInspect
                          ? () => setLivePreviewKey((prev) => (prev === seat.key ? null : seat.key))
                          : undefined
                      }
                    >
                      <div className={s.seatCardTop}>
                        <div className={s.seatIdentity}>
                          {posText ? <span className={s.seatPosBadge}>{posText}</span> : null}
                          <SeatBrandIcon model={seat.model} provider={seat.provider} />
                          <span className={s.seatModel} title={seat.label}>
                            {seat.displayModel}
                          </span>
                          {seat.reasoningEffort ? (
                            <span className={s.seatEffort}>
                              {({ none: "无思考", low: "低思考", medium: "中思考", high: "高思考", xhigh: "极高思考" } as Record<string, string>)[seat.reasoningEffort.toLowerCase()] ?? seat.reasoningEffort}
                            </span>
                          ) : null}
                        </div>

                        {isOk ? (
                          <span className={s.seatStatusOk}>
                            <CtrlCheckIcon size={12} aria-hidden="true" />
                            <span>已完成</span>
                          </span>
                        ) : isFailed ? (
                          <span className={s.seatStatusFailed}>
                            <SysWarnIcon size={12} aria-hidden="true" />
                            <span>失败（已降级）</span>
                          </span>
                        ) : isSkipped ? (
                          <span className={s.seatStatusSkipped}>已跳过</span>
                        ) : (
                          <span className={s.seatStatusRunning}>
                            <span className={s.runningDot} aria-hidden="true" />
                            <span>分析中</span>
                          </span>
                        )}
                      </div>

                      <div className={s.seatCardBottom}>
                        <span className={s.seatMetaMono}>
                          {isOk
                            ? metricText || seat.provider || "已返回观点"
                            : isFailed
                              ? seat.error || "调用失败"
                              : `已用时 ${formatDurationSeconds(elapsedMs) || "0.0s"} · 等待返回`}
                        </span>
                        {canInspect ? (
                          <button
                            type="button"
                            className={s.seatInspectLink}
                            onClick={(event) => {
                              event.stopPropagation();
                              setLivePreviewKey((prev) => (prev === seat.key ? null : seat.key));
                            }}
                          >
                            <span>{isPreviewOpen ? "收起观点" : "查看观点"}</span>
                            <CtrlChevronRightIcon size={12} aria-hidden="true" />
                          </button>
                        ) : seat.provider ? (
                          <span className={s.seatMetaMono}>{seat.provider}</span>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : null}

            {livePreviewSeat ? (
              <div className={s.livePreviewDrawer} data-testid="moa-live-preview">
                <div className={s.livePreviewHead}>
                  <span>{`${livePreviewSeat.displayModel} 独立参考观点`}</span>
                  <button
                    type="button"
                    className={s.expandToggleBtn}
                    onClick={() => setLivePreviewKey(null)}
                  >
                    收起
                  </button>
                </div>
                <div className={s.seatPaneBody}>
                  <MessageText text={livePreviewSeat.text} />
                </div>
              </div>
            ) : null}

            <div className={s.liveFooter}>
              <div className={s.liveFooterLeft}>
                {aggParsed.model ? (
                  <SeatBrandIcon model={aggParsed.model} provider={aggParsed.provider} />
                ) : (
                  <DocTreeIcon size={12} aria-hidden="true" />
                )}
                <span>
                  汇总席{" "}
                  {aggParsed.displayModel ? (
                    <span className={s.liveFooterModel}>{aggParsed.displayModel}</span>
                  ) : null}
                  {meta?.phase === "aggregating"
                    ? hasKnownTotal
                      ? ` · 正在综合 ${Math.min(doneSeats > 0 ? doneSeats : totalSeats, totalSeats)} 席意见…`
                      : " · 正在综合参考意见…"
                    : hasKnownTotal
                      ? ` · 等待 ${totalSeats} 席意见齐备后开始综合与工具调用`
                      : " · 等待参考意见齐备后开始综合与工具调用"}
                </span>
              </div>
              {meta?.fanout ? (
                <span className={s.liveFooterFanout}>{`触发方式：${meta.fanout === "user_turn" ? "每轮并发" : meta.fanout}`}</span>
              ) : null}
            </div>
          </>
        ) : (
          <>
            {/* Completed / History Playback Summary Bar */}
            <div className={s.summaryBar} data-expanded={expanded ? "true" : undefined}>
              <div className={s.summaryLeft}>
                <span className={s.summaryTitle}>
                  <DocTreeIcon size={12} aria-hidden="true" />
                  <span>{`${seats.length} 席独立参考已完成`}</span>
                </span>
                <span className={s.summaryMeta}>
                  {[
                    completedDurationMs ? `耗时 ${formatDurationSeconds(completedDurationMs)}` : "",
                    failedSeats > 0 ? `${failedSeats} 席未成功` : "",
                    meta?.archived ? "已归档，切换会话后可回放" : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>

                {!expanded ? (
                  <div className={s.summarySeatChips}>
                    {seats.map((seat, idx) => {
                      const posText = formatMoaReferencePosition(seat.index, seat.count).replace(/[（）]/g, "");
                      const dur = formatDurationSeconds(seat.durationMs);
                      const chipClickable = hasCompletedSeatDetails;
                      return (
                        <button
                          key={seat.key}
                          type="button"
                          className={s.seatQuickChip}
                          data-failed={seat.status === "failed" ? "true" : undefined}
                          disabled={!chipClickable}
                          onClick={
                            chipClickable
                              ? () => {
                                  setActiveTabIndex(idx);
                                  setExpanded(true);
                                }
                              : undefined
                          }
                          title={
                            chipClickable
                              ? `查看 ${seat.label} 的参考意见`
                              : seat.label
                          }
                        >
                          <SeatBrandIcon model={seat.model} provider={seat.provider} />
                          <span>
                            {`${posText ? `${posText} ` : ""}${seat.displayModel}${dur ? ` · ${dur}` : ""}`}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>

              {hasCompletedSeatDetails ? (
                <div className={s.summaryControls}>
                  {expanded && seats.length === 2 ? (
                    <div className={s.modeSegment} role="group" aria-label="参考意见展示视图">
                      <button
                        type="button"
                        className={s.modeBtn}
                        data-active={viewMode === "compare" ? "true" : undefined}
                        aria-pressed={viewMode === "compare"}
                        onClick={() => setViewMode("compare")}
                        data-testid="moa-view-compare-btn"
                      >
                        并排对比
                      </button>
                      <button
                        type="button"
                        className={s.modeBtn}
                        data-active={viewMode === "tabs" ? "true" : undefined}
                        aria-pressed={viewMode === "tabs"}
                        onClick={() => setViewMode("tabs")}
                        data-testid="moa-view-tabs-btn"
                      >
                        单席切换
                      </button>
                    </div>
                  ) : null}

                  <button
                    type="button"
                    className={s.expandToggleBtn}
                    aria-expanded={expanded}
                    onClick={() => setExpanded((prev) => !prev)}
                    data-testid="moa-expand-toggle"
                  >
                    <span>{expanded ? "收起" : seats.length === 2 ? "展开对比" : "展开查看"}</span>
                    <CollapsibleChevron open={expanded} size={12} />
                  </button>
                </div>
              ) : null}
            </div>

            {/* Expanded Comparison or Tabbed Body */}
            {hasCompletedSeatDetails ? (
              <Collapsible open={expanded}>
                {viewMode === "compare" && seats.length === 2 ? (
                  <div className={s.compareGrid} data-testid="moa-compare-grid">
                    {seats.map((seat) => (
                      <SeatContentPane key={seat.key} seat={seat} />
                    ))}
                  </div>
                ) : (
                  <div data-testid="moa-tabs-view">
                    {seats.length > 1 ? (
                      <div className={s.tabStrip} role="tablist" aria-label="参考席位切换">
                        {seats.map((seat, idx) => {
                          const posText = formatMoaReferencePosition(seat.index, seat.count).replace(/[（）]/g, "");
                          const isActive = idx === safeTabIndex;
                          return (
                            <button
                              key={seat.key}
                              type="button"
                              role="tab"
                              aria-selected={isActive}
                              className={s.seatTab}
                              data-active={isActive ? "true" : undefined}
                              onClick={() => setActiveTabIndex(idx)}
                              data-testid={`moa-seat-tab-${idx}`}
                            >
                              <SeatBrandIcon model={seat.model} provider={seat.provider} />
                              <span>{`${posText ? `${posText} ` : ""}${seat.displayModel}`}</span>
                            </button>
                          );
                        })}
                      </div>
                    ) : null}
                    {seats[safeTabIndex] ? <SeatContentPane seat={seats[safeTabIndex]!} /> : null}
                  </div>
                )}
              </Collapsible>
            ) : null}
          </>
        )}
      </div>
      ) : null}

      {/* 1px minimalist Aggregator Attribution Divider */}
      {showAggregatorDivider ? (
        <div className={s.aggregatorDivider} data-testid="moa-aggregator-divider">
          <span className={s.aggregatorDividerText}>
            {aggParsed.model ? (
              <SeatBrandIcon model={aggParsed.model} provider={aggParsed.provider} />
            ) : (
              <DocTreeIcon size={12} aria-hidden="true" />
            )}
            <span>
              汇总裁决
              {aggParsed.displayModel ? (
                <>
                  {" · "}
                  <span className={s.aggregatorDividerModel}>{aggParsed.displayModel}</span>
                </>
              ) : null}
              {completedSeatCount > 0 ? `（综合 ${completedSeatCount} 席参考意见）` : null}
            </span>
          </span>
          <span className={s.aggregatorDividerLine} aria-hidden="true" />
        </div>
      ) : null}
    </div>
  );
}
