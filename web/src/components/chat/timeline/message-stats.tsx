import { registerEscapeHandler } from "@/lib/shortcut-registry";
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { DocTreeIcon, SysInfoIcon } from "@hermes/icons";
import type { SessionUsageResult } from "@hermes/protocol";
import {
  formatDurationMs,
  formatTokPerSec,
  formatTokens,
} from "@/lib/format";
import { observeScrollFrames, type WheelMove } from "@/lib/scroll-frame";
import type { AssistantMessageStats, ChatMessage } from "../chat-types";
import { TraceChatContext } from "../preview-rail/trace-context";
import traceStyles from "../preview-rail/trace-tab.module.css";
import s from "./message-stats.module.css";

const POPOVER_GAP_PX = 8;
const VIEWPORT_MARGIN_PX = 8;

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export interface PopoverPlacement {
  top: number;
  left: number;
  side: "top" | "bottom";
}

export function computeStatsPopoverPlacement(
  anchor: Pick<DOMRect, "top" | "bottom" | "left" | "right">,
  popover: { width: number; height: number },
  viewport: { width: number; height: number; minTop?: number },
): PopoverPlacement {
  const minTop = Math.max(VIEWPORT_MARGIN_PX, viewport.minTop ?? VIEWPORT_MARGIN_PX);
  const spaceAbove = anchor.top - minTop;
  const spaceBelow = viewport.height - anchor.bottom - VIEWPORT_MARGIN_PX;
  const fitsAbove = spaceAbove >= popover.height + POPOVER_GAP_PX;
  const side: "top" | "bottom" =
    fitsAbove || spaceAbove >= spaceBelow ? "top" : "bottom";

  const rawTop =
    side === "top"
      ? anchor.top - popover.height - POPOVER_GAP_PX
      : anchor.bottom + POPOVER_GAP_PX;
  const maxTop = Math.max(VIEWPORT_MARGIN_PX, viewport.height - popover.height - VIEWPORT_MARGIN_PX);
  const top = Math.min(Math.max(VIEWPORT_MARGIN_PX, rawTop), maxTop);

  const maxLeft = Math.max(VIEWPORT_MARGIN_PX, viewport.width - popover.width - VIEWPORT_MARGIN_PX);
  const left = Math.min(Math.max(VIEWPORT_MARGIN_PX, anchor.left), maxLeft);

  return { top, left, side };
}

const FINISH_REASON_LABEL: Record<string, string> = {
  stop: "正常",
  end_turn: "正常",
  length: "达到长度上限",
  tool_use: "调用工具",
  tool_calls: "调用工具",
  error: "出错",
  interrupted: "已中断",
  content_filter: "被内容审核拦截",
};

function finishReasonRisk(reason: string | undefined): "warn" | "err" | undefined {
  if (!reason) return undefined;
  if (reason === "length" || reason === "content_filter") return "warn";
  if (reason === "error") return "err";
  return undefined;
}

export function sessionUsageFallbackStats(
  message: ChatMessage,
  sessionUsage: SessionUsageResult | null | undefined,
): AssistantMessageStats | undefined {
  if (message.role !== "assistant" || message.status === "streaming" || message.status === "error") return undefined;
  if (!sessionUsage) return undefined;

  const stats: AssistantMessageStats = {};
  const tokensInput = sessionUsage.input ?? sessionUsage.prompt;
  const tokensOutput = sessionUsage.output ?? sessionUsage.completion;
  const tokensTotal = sessionUsage.total ?? (
    typeof tokensInput === "number" || typeof tokensOutput === "number"
      ? (tokensInput ?? 0) + (tokensOutput ?? 0)
      : undefined
  );

  if (typeof tokensInput === "number") stats.tokensInput = tokensInput;
  if (typeof tokensOutput === "number") stats.tokensOutput = tokensOutput;
  if (typeof tokensTotal === "number") stats.tokensTotal = tokensTotal;
  if (typeof sessionUsage.cache_read === "number") stats.cacheRead = sessionUsage.cache_read;
  if (typeof sessionUsage.cache_write === "number") stats.cacheWrite = sessionUsage.cache_write;
  if (
    typeof sessionUsage.reasoning === "number" &&
    Number.isFinite(sessionUsage.reasoning) &&
    sessionUsage.reasoning > 0
  ) {
    stats.reasoningTokens = sessionUsage.reasoning;
  }
  if (typeof sessionUsage.calls === "number") stats.apiCalls = sessionUsage.calls;
  if (typeof sessionUsage.model === "string" && sessionUsage.model) stats.model = sessionUsage.model;

  const costStatus = typeof sessionUsage.cost_status === "string"
    ? sessionUsage.cost_status.toLowerCase()
    : undefined;
  if (
    typeof sessionUsage.cost_usd === "number" &&
    Number.isFinite(sessionUsage.cost_usd) &&
    costStatus !== "stale_pricing" &&
    costStatus !== "unknown"
  ) {
    stats.costUsd = sessionUsage.cost_usd;
  }

  return Object.keys(stats).length > 0 ? stats : undefined;
}

export function MessageStatsFooter({
  stats,
  messageId,
  onOpenTrace,
}: {
  stats: AssistantMessageStats;
  messageId?: string;
  onOpenTrace?: () => void;
}) {
  const traceChat = useContext(TraceChatContext);
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const canOpenTrace = Boolean(onOpenTrace || traceChat);

  const handleOpenTrace = useCallback(() => {
    setOpen(false);
    if (onOpenTrace) {
      onOpenTrace();
      return;
    }
    const resolvedId =
      messageId ?? buttonRef.current?.closest<HTMLElement>("[data-message-id]")?.dataset.messageId;
    traceChat?.openTraceForMessage({ messageId: resolvedId });
  }, [messageId, onOpenTrace, traceChat]);

  const measurePosition = useCallback((closeIfHidden = false, move?: WheelMove) => {
    const button = buttonRef.current;
    const popover = popoverRef.current;
    if (!button || !popover || typeof window === "undefined") return;

    const scrollHost = button.closest<HTMLElement>('[data-part="timeline-scroll"]');
    const rect = button.getBoundingClientRect();
    const dy = move && move.el.contains(button) ? move.top - move.el.scrollTop : 0;
    const anchor = { top: rect.top - dy, bottom: rect.bottom - dy, left: rect.left, right: rect.right };
    // A wheel outside the timeline moves its clip and the button together.
    const hostBox = scrollHost?.getBoundingClientRect();
    const hostDy = move && move.el !== scrollHost && move.el.contains(scrollHost) ? dy : 0;
    const hostRect = hostBox && { top: hostBox.top - hostDy, bottom: hostBox.bottom - hostDy };
    if (closeIfHidden) {
      if (hostRect && (anchor.bottom < hostRect.top || anchor.top > hostRect.bottom)) {
        return () => setOpen(false);
      }
      if (
        anchor.bottom < 0 ||
        anchor.top > window.innerHeight ||
        anchor.right < 0 ||
        anchor.left > window.innerWidth
      ) {
        return () => setOpen(false);
      }
    }

    const popRect = popover.getBoundingClientRect();
    const { top, left, side } = computeStatsPopoverPlacement(
      anchor,
      {
        width: popRect.width || popover.offsetWidth || 240,
        height: popRect.height || popover.offsetHeight || 160,
      },
      {
        width: window.innerWidth,
        height: window.innerHeight,
        minTop: hostRect ? Math.max(VIEWPORT_MARGIN_PX, hostRect.top + 4) : VIEWPORT_MARGIN_PX,
      },
    );
    // Tracking the button only moves this fixed portal. Keep React out of
    // the frame loop until the button leaves the viewport and we close it.
    const transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0px)`;
    return () => {
      if (popover.style.transform !== transform) popover.style.transform = transform;
      if (popover.dataset.side !== side) popover.dataset.side = side;
    };
  }, []);

  useIsomorphicLayoutEffect(() => {
    if (!open) return;
    measurePosition()?.();
  }, [open, stats, measurePosition]);

  useEffect(() => {
    if (!open) return;

    const onMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (buttonRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setOpen(false);
    };

    const unbindEscape = registerEscapeHandler({
      id: "message-stats-popover", priority: 90, capture: true, allowInEditable: true,
      overlay: '[data-testid="message-stats-popover"]',
      handler: () => { setOpen(false); buttonRef.current?.focus(); return true; },
    });

    // Capture also sees sibling panes and scrollable content in the portal.
    // Only the viewport or an ancestor of the button can move the anchor.
    const movesButton = (target: EventTarget | null) =>
      !(target instanceof Element) || target.contains(buttonRef.current);
    const frames = observeScrollFrames((move, requested) => {
      if (requested || (move && movesButton(move.el))) return measurePosition(true, move);
    });
    const onScrollOrResize = (event: Event) => {
      if (movesButton(event.target)) frames.request();
    };

    document.addEventListener("mousedown", onMouseDown);
    window.addEventListener("scroll", onScrollOrResize, { passive: true, capture: true });
    window.addEventListener("resize", onScrollOrResize, { passive: true });
    return () => {
      frames.disconnect();
      document.removeEventListener("mousedown", onMouseDown);
      unbindEscape();
      window.removeEventListener("scroll", onScrollOrResize, { capture: true });
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [open, measurePosition]);

  const inlineParts: string[] = [];
  if (stats.ttftMs !== undefined) inlineParts.push(`TTFT ${formatDurationMs(stats.ttftMs)}`);
  if (stats.durationMs !== undefined) inlineParts.push(formatDurationMs(stats.durationMs));
  if (stats.tokensTotal !== undefined) inlineParts.push(formatTokens(stats.tokensTotal));
  if (typeof stats.reasoningTokens === "number" && stats.reasoningTokens > 0) {
    inlineParts.push(`思考 ${formatTokens(stats.reasoningTokens)}`);
  }
  if (stats.tokPerSec !== undefined) inlineParts.push(`${formatTokPerSec(stats.tokPerSec)} tok/s`);
  const hasPopoverMeta =
    inlineParts.length > 0 ||
    Boolean(stats.model) ||
    Boolean(stats.executedRoute) ||
    Boolean(stats.fallbackFrom);

  if (!hasPopoverMeta) return null;

  const risk = finishReasonRisk(stats.finishReason);
  // P2-2：TTFT / 耗时 / tokens / tok/s 默认不铺在每条回复下面，收进「统计」
  // 弹层；只有回复被截断等需要注意的情况才直接露出来。
  const inline = risk !== undefined;

  const popoverNode =
    open && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={popoverRef}
            className={s.messageStatsPopover}
            role="dialog"
            data-testid="message-stats-popover"
            aria-label="回复详细统计"
            style={{ top: 0, left: 0 }}
          >
            <dl>
              {stats.ttftMs !== undefined ? (
                <>
                  <dt>首字</dt>
                  <dd>{formatDurationMs(stats.ttftMs)}</dd>
                </>
              ) : null}
              {stats.durationMs !== undefined ? (
                <>
                  <dt>耗时</dt>
                  <dd>{formatDurationMs(stats.durationMs)}</dd>
                </>
              ) : null}
              {stats.tokPerSec !== undefined ? (
                <>
                  <dt>速度</dt>
                  <dd>{formatTokPerSec(stats.tokPerSec)} tok/s</dd>
                </>
              ) : null}
              {stats.model ? (
                <>
                  <dt>模型</dt>
                  <dd className={s.messageStatsModel} title={stats.model}>{stats.model}</dd>
                </>
              ) : null}
              {stats.executedRoute ? (
                <>
                  <dt>实际执行</dt>
                  <dd className={s.messageStatsModel} title={`${stats.executedRoute.provider} / ${stats.executedRoute.model}`}>
                    {stats.executedRoute.model}
                    {stats.executedRoute.provider ? ` (${stats.executedRoute.provider})` : ""}
                  </dd>
                </>
              ) : null}
              {stats.fallbackFrom ? (
                <>
                  <dt>降级来源</dt>
                  <dd className={s.messageStatsModel} data-risk="warn" title={`${stats.fallbackFrom.provider} / ${stats.fallbackFrom.model}`}>
                    {stats.fallbackFrom.model}
                    {stats.fallbackFrom.provider ? ` (${stats.fallbackFrom.provider})` : ""}
                  </dd>
                </>
              ) : null}
              {stats.tokensInput !== undefined ? (
                <>
                  <dt>输入</dt>
                  <dd>{formatTokens(stats.tokensInput)}</dd>
                </>
              ) : null}
              {stats.tokensOutput !== undefined ? (
                <>
                  <dt>输出</dt>
                  <dd>{formatTokens(stats.tokensOutput)}</dd>
                </>
              ) : null}
              {typeof stats.reasoningTokens === "number" && stats.reasoningTokens > 0 ? (
                <>
                  <dt>思考</dt>
                  <dd>{formatTokens(stats.reasoningTokens)}</dd>
                </>
              ) : null}
              {stats.cacheRead !== undefined || stats.cacheWrite !== undefined ? (
                <>
                  <dt>缓存</dt>
                  <dd>
                    读 {formatTokens(stats.cacheRead)} / 写 {formatTokens(stats.cacheWrite)}
                  </dd>
                </>
              ) : null}
              {stats.apiCalls !== undefined ? (
                <>
                  <dt>API</dt>
                  <dd>{stats.apiCalls} 次调用</dd>
                </>
              ) : null}
              {stats.finishReason ? (
                <>
                  <dt>结束</dt>
                  <dd data-risk={risk}>
                    {FINISH_REASON_LABEL[stats.finishReason] ?? stats.finishReason}
                  </dd>
                </>
              ) : null}
            </dl>
            {canOpenTrace ? (
              <div className={traceStyles.statsTraceFooter}>
                <span className={traceStyles.statsTraceLabel}>排查全链路明细</span>
                <button
                  type="button"
                  className={traceStyles.statsTraceBtn}
                  data-testid="message-stats-open-trace"
                  onClick={handleOpenTrace}
                >
                  <DocTreeIcon size={12} aria-hidden="true" />
                  <span>查看本轮轨迹 →</span>
                </button>
              </div>
            ) : null}
          </div>,
          document.body,
        )
      : null;

  return (
    <span className={s.messageStats} data-risk={risk}>
      {inline ? (
        <span className={s.messageStatsInline}>
          {inlineParts.map((part, idx) => (
            <span key={idx}>{part}</span>
          ))}
        </span>
      ) : null}
      <button
        ref={buttonRef}
        type="button"
        className={s.messageStatsToggle}
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label="查看详细统计"
        title="详细统计"
      >
        <SysInfoIcon size={12} strokeWidth={2} aria-hidden="true" />
      </button>
      {popoverNode}
    </span>
  );
}
