import { useCallback, useEffect, useRef, useState } from "react";
import { CtrlChevronDownIcon, CtrlChevronUpIcon } from "@hermes/icons";
import type { SessionSummary, SessionUsageResult } from "@hermes/protocol";
import { Popover } from "@hermes/shared-ui";
import {
  contextUsagePercent,
  contextUsageRisk,
} from "@/lib/context-usage";
import { isSkillInvocationText } from "@/lib/skill-invocation";
import { readUiValue, subscribeUiKey, writeUiValue } from "@/lib/ui-store";
import type { ContextInspector } from "@/hooks/use-context-inventory";
import type { ChatMessage } from "./chat-types";
import type {
  ComposerContextUsage,
  ComposerSessionTotals,
  ComposerTelemetryProps,
} from "./composer-types";
import { ContextAnalyzer } from "./context-analyzer";
import { contextRiskText } from "./goose-composer-context";
import s from "./composer-telemetry-ribbon.module.css";

export const COMPOSER_TELEMETRY_COLLAPSED_KEY = "hermes.composer-telemetry-collapsed";
export const CONTEXT_CAPSULE_WARNING_PERCENT = 80;
export const CONTEXT_CAPSULE_DANGER_PERCENT = 95;

export type ContextCapsuleTier = "normal" | "warning" | "danger";

export interface ConversationTelemetrySummary {
  turns: number;
  steps: number;
  fallbackAvgTps?: number;
}

export interface CurrentTurnTelemetrySummary {
  steps: number;
  awaitingFirstOutput: boolean;
}

function messageToolStepCount(message: ChatMessage): number {
  if (message.tools?.length) return message.tools.length;
  if (message.blocks?.length) {
    return message.blocks.filter((block) => block.type === "tool").length;
  }
  return 0;
}

function messageHasSubstantiveOutput(message: ChatMessage): boolean {
  if (message.text?.trim()) return true;
  if (message.reasoning?.trim()) return true;
  if (message.images?.length) return true;
  if (messageToolStepCount(message) > 0) return true;
  if (message.blocks?.length) {
    return message.blocks.some((block) => {
      if (block.type === "progress") return false;
      if (block.type === "text" || block.type === "reasoning") {
        return Boolean(block.text.trim());
      }
      return true;
    });
  }
  return false;
}

/**
 * 统计当前最新一轮（最后一条真实用户消息之后）的工具步数与是否仍在等待首响应。
 * 用于常驻 Bot Chat 等多轮会话在刚发新消息时与历史累计步数区分开来。
 */
export function summarizeCurrentTurnTelemetry(
  messages: readonly ChatMessage[],
  options: { providerWaiting?: boolean } = {},
): CurrentTurnTelemetrySummary {
  let lastUserIndex = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg?.role === "user" && !isSkillInvocationText(msg.text)) {
      lastUserIndex = i;
      break;
    }
  }

  const currentMessages = lastUserIndex >= 0 ? messages.slice(lastUserIndex + 1) : messages;
  let steps = 0;
  let hasOutput = false;

  for (const message of currentMessages) {
    if (message.role === "system") continue;
    steps += messageToolStepCount(message);
    if (!hasOutput && messageHasSubstantiveOutput(message)) {
      hasOutput = true;
    }
  }

  return {
    steps,
    awaitingFirstOutput: Boolean(options.providerWaiting) || (steps === 0 && !hasOutput),
  };
}

export function isProviderWaitStatusKind(kind: string | undefined): boolean {
  return kind === "provider_wait" || kind === "provider_retry" || kind === "provider_stalled";
}

export function buildDetailComposerTelemetry(input: {
  running: boolean;
  messages: readonly ChatMessage[];
  session?: SessionSummary | null;
  turnStartedAt?: number;
  statusKind?: string;
  sessionUsage?: SessionUsageResult | null;
  contextUsage?: ComposerContextUsage | null;
  contextInspector?: ContextInspector;
}): ComposerTelemetryProps {
  const conversation = summarizeConversationTelemetry(input.messages, input.session);
  const currentTurn = summarizeCurrentTurnTelemetry(input.messages, {
    providerWaiting: isProviderWaitStatusKind(input.statusKind),
  });
  return {
    running: input.running,
    turns: conversation.turns,
    steps: conversation.steps,
    currentTurnSteps: currentTurn.steps,
    awaitingFirstOutput: currentTurn.awaitingFirstOutput,
    turnStartedAt: input.turnStartedAt,
    sessionUsage: input.sessionUsage,
    sessionTotals: input.session
      ? {
          inputTokens: input.session.input_tokens,
          outputTokens: input.session.output_tokens,
          cacheReadTokens: input.session.cache_read_tokens,
        }
      : null,
    fallbackAvgTps: conversation.fallbackAvgTps,
    contextUsage: input.contextUsage,
    contextInspector: input.contextInspector,
    showCompressCommand: true,
  };
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function summarizeConversationTelemetry(
  messages: readonly ChatMessage[],
  session?: Pick<SessionSummary, "tool_call_count"> | null,
): ConversationTelemetrySummary {
  let turns = 0;
  let steps = 0;
  let fallbackAvgTps: number | undefined;

  for (const message of messages) {
    if (message.role === "user") {
      turns += 1;
    }
    if (message.tools?.length) {
      steps += message.tools.length;
    }
    if (message.role === "assistant") {
      const tps = finiteNumber(message.stats?.tokPerSec);
      if (tps !== undefined && tps > 0) {
        fallbackAvgTps = tps;
      }
    }
  }

  if (turns === 0 && messages.some((message) => message.role === "assistant")) {
    turns = 1;
  }

  const persistedSteps = finiteNumber(session?.tool_call_count);
  if (persistedSteps !== undefined && persistedSteps > steps) {
    steps = persistedSteps;
  }

  return { turns, steps, fallbackAvgTps };
}

export function formatCompactTokens(value: number | undefined): string {
  const num = finiteNumber(value);
  if (num === undefined) return "-";
  const safe = Math.max(0, num);
  if (safe >= 1_000_000) {
    return `${(safe / 1_000_000).toFixed(safe >= 10_000_000 ? 0 : 1)}M`;
  }
  if (safe >= 1_000) {
    return `${(safe / 1_000).toFixed(safe >= 100_000 ? 0 : 1)}K`;
  }
  return String(Math.round(safe));
}

export function formatStopwatch(elapsedMs: number): string {
  const safeMs = Math.max(0, Number.isFinite(elapsedMs) ? elapsedMs : 0);
  const seconds = safeMs / 1000;
  if (seconds < 60) {
    return `${seconds.toFixed(1)}s`;
  }
  const minutes = Math.floor(seconds / 60);
  const remSeconds = Math.floor(seconds % 60);
  return `${minutes}m${String(remSeconds).padStart(2, "0")}s`;
}

export function contextCapsuleTier(percent: number | undefined): ContextCapsuleTier {
  if (percent === undefined || !Number.isFinite(percent)) return "normal";
  if (percent >= CONTEXT_CAPSULE_DANGER_PERCENT) return "danger";
  if (percent >= CONTEXT_CAPSULE_WARNING_PERCENT) return "warning";
  return "normal";
}

export function resolveTotalTokens(
  usage?: SessionUsageResult | null,
  sessionTotals?: ComposerSessionTotals | null,
): number | undefined {
  const directTotal = finiteNumber(usage?.total);
  if (directTotal !== undefined && directTotal > 0) return directTotal;

  const liveInput = finiteNumber(usage?.input ?? usage?.prompt);
  const liveOutput = finiteNumber(usage?.output ?? usage?.completion);
  if ((liveInput ?? 0) > 0 || (liveOutput ?? 0) > 0) {
    return (liveInput ?? 0) + (liveOutput ?? 0);
  }

  const storedInput = finiteNumber(sessionTotals?.inputTokens);
  const storedOutput = finiteNumber(sessionTotals?.outputTokens);
  if ((storedInput ?? 0) > 0 || (storedOutput ?? 0) > 0) {
    return (storedInput ?? 0) + (storedOutput ?? 0);
  }

  return undefined;
}

export function resolveCacheHitPct(
  usage?: SessionUsageResult | null,
  sessionTotals?: ComposerSessionTotals | null,
): number | undefined {
  const directPct = finiteNumber(usage?.cache_hit_pct);
  const liveCacheRead = finiteNumber(usage?.cache_read);
  if (directPct !== undefined && (directPct > 0 || (liveCacheRead !== undefined && liveCacheRead > 0))) {
    return Math.max(0, Math.min(100, Math.round(directPct)));
  }

  if (liveCacheRead !== undefined && liveCacheRead > 0) {
    const prompt = finiteNumber(usage?.prompt);
    const input = finiteNumber(usage?.input) ?? 0;
    const cacheWrite = finiteNumber(usage?.cache_write) ?? 0;
    const denom = prompt !== undefined && prompt >= liveCacheRead
      ? prompt
      : input + liveCacheRead + cacheWrite;
    if (denom > 0) {
      return Math.max(0, Math.min(100, Math.round((liveCacheRead / denom) * 100)));
    }
  }

  const storedCacheRead = finiteNumber(sessionTotals?.cacheReadTokens);
  if (storedCacheRead !== undefined && storedCacheRead > 0) {
    const storedInput = finiteNumber(sessionTotals?.inputTokens) ?? 0;
    const denom = storedInput >= storedCacheRead ? storedInput : storedInput + storedCacheRead;
    if (denom > 0) {
      return Math.max(0, Math.min(100, Math.round((storedCacheRead / denom) * 100)));
    }
  }

  return undefined;
}

export function resolveAvgTps(
  usage?: SessionUsageResult | null,
  fallbackAvgTps?: number,
): number | undefined {
  const live = finiteNumber(usage?.avg_tps);
  if (live !== undefined && live > 0) return live;
  const fallback = finiteNumber(fallbackAvgTps);
  if (fallback !== undefined && fallback > 0) return fallback;
  return undefined;
}

export function isTelemetryVisible(telemetry?: ComposerTelemetryProps | null): boolean {
  if (!telemetry) return false;
  return telemetry.running || telemetry.turns > 0;
}

function readPersistedCollapsed(): boolean {
  return readUiValue<unknown>(COMPOSER_TELEMETRY_COLLAPSED_KEY, false) === true;
}

export function useTelemetryRibbonState(telemetry?: ComposerTelemetryProps | null) {
  const [storedCollapsed, setStoredCollapsed] = useState<boolean>(readPersistedCollapsed);

  useEffect(() => {
    setStoredCollapsed(readPersistedCollapsed());
    return subscribeUiKey(COMPOSER_TELEMETRY_COLLAPSED_KEY, () => {
      setStoredCollapsed(readPersistedCollapsed());
    });
  }, []);

  const collapsed = telemetry?.collapsed ?? storedCollapsed;
  const setCollapsed = useCallback(
    (next: boolean) => {
      if (telemetry?.onCollapsedChange) {
        telemetry.onCollapsedChange(next);
        return;
      }
      setStoredCollapsed(next);
      writeUiValue(COMPOSER_TELEMETRY_COLLAPSED_KEY, next);
    },
    [telemetry],
  );

  return {
    visible: isTelemetryVisible(telemetry),
    collapsed,
    setCollapsed,
  };
}

function LiveStopwatch({
  running,
  turnStartedAt,
  overrideMs,
}: {
  running: boolean;
  turnStartedAt: number | undefined;
  overrideMs: number | undefined;
}) {
  const spanRef = useRef<HTMLSpanElement>(null);
  const initialMs =
    overrideMs !== undefined
      ? overrideMs
      : running && turnStartedAt
        ? Math.max(0, Date.now() - turnStartedAt)
        : 0;

  useEffect(() => {
    const el = spanRef.current;
    if (!el) return;
    if (overrideMs !== undefined) {
      el.textContent = formatStopwatch(overrideMs);
      return;
    }
    if (!running || !turnStartedAt) {
      el.textContent = formatStopwatch(0);
      return;
    }
    // Update the DOM text node directly at 10Hz — 0 React re-renders of the
    // telemetry ribbon or context popover while streaming.
    const tick = () => {
      el.textContent = formatStopwatch(Math.max(0, Date.now() - turnStartedAt));
    };
    tick();
    const timer = window.setInterval(tick, 100);
    return () => window.clearInterval(timer);
  }, [overrideMs, running, turnStartedAt]);

  return (
    <span ref={spanRef} className={s.elapsed} data-testid="telemetry-stopwatch">
      {formatStopwatch(initialMs)}
    </span>
  );
}

function MiniContextRing({ percent }: { percent: number }) {
  const size = 12;
  const radius = 4.5;
  const circumference = 2 * Math.PI * radius;
  const progress = Math.max(0, Math.min(100, percent)) / 100;
  const offset = circumference - progress * circumference;

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className={s.ring}
      aria-hidden="true"
    >
      <circle
        className={s.ringTrack}
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        strokeWidth="1.8"
      />
      <circle
        className={s.ringValue}
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        strokeWidth="1.8"
        strokeLinecap={progress > 0 ? "round" : "butt"}
        strokeDasharray={circumference}
        strokeDashoffset={offset}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
    </svg>
  );
}

function PopoverTelemetryGrid({
  usage,
  sessionTotals,
  cacheHitPct,
  avgTps,
}: {
  usage?: SessionUsageResult | null;
  sessionTotals?: ComposerSessionTotals | null;
  cacheHitPct?: number;
  avgTps?: number;
}) {
  const inputTokens = finiteNumber(usage?.input ?? usage?.prompt ?? sessionTotals?.inputTokens);
  const outputTokens = finiteNumber(usage?.output ?? usage?.completion ?? sessionTotals?.outputTokens);

  const items: Array<{ label: string; value: string }> = [];
  if (inputTokens !== undefined && inputTokens > 0) {
    items.push({ label: "累计输入", value: formatCompactTokens(inputTokens) });
  }
  if (outputTokens !== undefined && outputTokens > 0) {
    items.push({ label: "累计输出", value: formatCompactTokens(outputTokens) });
  }
  if (cacheHitPct !== undefined) {
    items.push({ label: "缓存命中", value: `${cacheHitPct}%` });
  }
  if (avgTps !== undefined && avgTps > 0) {
    items.push({ label: "平均速率", value: `${Math.round(avgTps)} tok/s` });
  }

  if (items.length === 0) return null;

  return (
    <dl className={s.popoverMetrics}>
      {items.map((item) => (
        <div key={item.label} className={s.popoverMetricItem}>
          <dt>{item.label}</dt>
          <dd>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function ContextCapsulePopover({
  usage,
  telemetry,
  cacheHitPct,
  avgTps,
  compact = false,
}: {
  usage: ComposerContextUsage;
  telemetry: ComposerTelemetryProps;
  cacheHitPct?: number;
  avgTps?: number;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const rawPercent = contextUsagePercent(usage);
  const percent = Math.max(0, Math.min(100, rawPercent ?? 0));
  const tier = contextCapsuleTier(rawPercent);
  const risk = contextUsageRisk(usage);
  const usedLabel = formatCompactTokens(usage.used);
  const estimatedPrefix = usage.estimated && typeof usage.used === "number" ? "约 " : "";
  const ratioLabel = usage.max
    ? `${estimatedPrefix}${usedLabel} / ${formatCompactTokens(usage.max)}`
    : `${estimatedPrefix}${usedLabel}`;
  const percentLabel = rawPercent === undefined
    ? "-"
    : rawPercent > 0 && rawPercent < 1
      ? "<1%"
      : `${Math.round(rawPercent)}%`;
  const title = usage.model
    ? `${usage.model} · 上下文窗口 ${ratioLabel}（${percentLabel}）`
    : `上下文窗口 ${ratioLabel}（${percentLabel}）`;
  const riskText = contextRiskText(risk, telemetry.running);
  const inspector = telemetry.contextInspector;

  const fallbackSummary = (
    <div className={s.popoverSummary}>
      <div className={s.popoverHead}>
        <span className={s.popoverTitle}>上下文窗口占用</span>
        <span className={s.popoverRatio} data-tier={tier}>
          {ratioLabel} · {percentLabel}
        </span>
      </div>
      {usage.model ? <div className={s.popoverModel}>{usage.model}</div> : null}
      <div className={s.popoverMeter} aria-hidden="true">
        <span data-tier={tier} style={{ transform: `scaleX(${percent / 100})` }} />
      </div>
      <PopoverTelemetryGrid
        usage={telemetry.sessionUsage}
        sessionTotals={telemetry.sessionTotals}
        cacheHitPct={cacheHitPct}
        avgTps={avgTps}
      />
      {usage.estimated ? (
        <div className={s.popoverMeta}>根据当前对话内容估算，不等于累计消耗的 Token</div>
      ) : null}
      {typeof usage.compressions === "number" && usage.compressions > 0 ? (
        <div className={s.popoverMeta}>已压缩 {usage.compressions} 次</div>
      ) : null}
      {telemetry.showCompressCommand !== false ? (
        <div className={s.popoverMeta}>输入 /compress 手动压缩上下文</div>
      ) : null}
    </div>
  );

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={compact ? s.earContextBtn : s.contextCapsule}
          data-tier={tier}
          data-open={open ? "true" : undefined}
          data-testid={compact ? "telemetry-ear-context" : "telemetry-context-capsule"}
          aria-label="上下文窗口"
          title={open ? undefined : title}
        >
          <MiniContextRing percent={percent} />
          <span className={s.capsulePercent}>{percentLabel}</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className={s.popover}
          data-wide={inspector ? "true" : undefined}
          side="top"
          align="end"
          sideOffset={8}
          aria-label="上下文窗口"
        >
          {riskText ? (
            <div className={s.popoverWarning} data-risk={risk}>
              {riskText}
            </div>
          ) : null}
          {inspector ? (
            <>
              <ContextAnalyzer
                inspector={inspector}
                busy={telemetry.running}
                fallback={fallbackSummary}
              />
              <PopoverTelemetryGrid
                usage={telemetry.sessionUsage}
                sessionTotals={telemetry.sessionTotals}
                cacheHitPct={cacheHitPct}
                avgTps={avgTps}
              />
            </>
          ) : (
            fallbackSummary
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function ComposerTelemetryEar({
  telemetry,
  onExpand,
}: {
  telemetry: ComposerTelemetryProps;
  onExpand: () => void;
}) {
  if (!isTelemetryVisible(telemetry)) return null;

  const totalTokens = resolveTotalTokens(telemetry.sessionUsage, telemetry.sessionTotals);
  const cacheHitPct = resolveCacheHitPct(telemetry.sessionUsage, telemetry.sessionTotals);
  const avgTps = resolveAvgTps(telemetry.sessionUsage, telemetry.fallbackAvgTps);
  const effectiveTurns = telemetry.running ? Math.max(1, telemetry.turns) : telemetry.turns;
  const compactStat = totalTokens !== undefined
    ? formatCompactTokens(totalTokens)
    : `${effectiveTurns} 轮`;

  return (
    <div className={s.earRow} data-testid="composer-telemetry-ear">
      <div className={s.earTab} data-state={telemetry.running ? "running" : "idle"}>
        <button
          type="button"
          className={s.earExpandBtn}
          onClick={onExpand}
          aria-label="展开状态条"
          title="展开顶部状态条"
        >
          <CtrlChevronUpIcon size={12} aria-hidden="true" />
          {telemetry.running ? <span className={s.earPulseDot} aria-hidden="true" /> : null}
          <span className={s.earStat}>{compactStat}</span>
        </button>
        {telemetry.contextUsage ? (
          <>
            <span className={s.earSep} aria-hidden="true">·</span>
            <ContextCapsulePopover
              usage={telemetry.contextUsage}
              telemetry={telemetry}
              cacheHitPct={cacheHitPct}
              avgTps={avgTps}
              compact
            />
          </>
        ) : null}
      </div>
    </div>
  );
}

export function ComposerTelemetryRibbon({
  telemetry,
  onCollapse,
  standalone = false,
}: {
  telemetry: ComposerTelemetryProps;
  onCollapse?: () => void;
  /** When true, manages collapsed/ear transition inline (convenient for standalone rendering). */
  standalone?: boolean;
}) {
  const internalState = useTelemetryRibbonState(standalone ? telemetry : null);
  const visible = isTelemetryVisible(telemetry);
  const { running, turns, steps, turnStartedAt, elapsedMsOverride } = telemetry;

  if (!visible) return null;

  if (standalone && internalState.collapsed) {
    return (
      <ComposerTelemetryEar
        telemetry={telemetry}
        onExpand={() => internalState.setCollapsed(false)}
      />
    );
  }

  const handleCollapse = onCollapse ?? (() => internalState.setCollapsed(true));
  const effectiveTurns = running ? Math.max(1, turns) : turns;
  const avgTps = resolveAvgTps(telemetry.sessionUsage, telemetry.fallbackAvgTps);
  const totalTokens = resolveTotalTokens(telemetry.sessionUsage, telemetry.sessionTotals);
  const cacheHitPct = resolveCacheHitPct(telemetry.sessionUsage, telemetry.sessionTotals);
  const currentSteps = finiteNumber(telemetry.currentTurnSteps);
  const isWaitingResponse = running && telemetry.awaitingFirstOutput === true;
  const phase = !running ? "idle" : isWaitingResponse ? "waiting" : "running";
  const statusLabel = isWaitingResponse ? "等待响应" : "运行中";
  const stepText =
    running && currentSteps !== undefined
      ? currentSteps > 0
        ? `第 ${effectiveTurns} 轮 · 本轮 ${Math.floor(currentSteps)} 步`
        : `第 ${effectiveTurns} 轮`
      : steps > 0
        ? `${effectiveTurns} 轮 ${steps} 步`
        : `${effectiveTurns} 轮`;
  const stepTitle =
    running && currentSteps !== undefined && steps > currentSteps
      ? `累计 ${effectiveTurns} 轮 ${steps} 步（本轮 ${Math.floor(currentSteps)} 步）`
      : undefined;

  return (
    <div
      className={s.ribbon}
      data-state={running ? "running" : "idle"}
      data-phase={phase}
      data-testid="composer-telemetry-ribbon"
      role="status"
      aria-live="off"
    >
      <div className={s.left}>
        {running ? (
          <>
            <span className={s.statusGroup}>
              <span className={s.pulseDot} aria-hidden="true" />
              <span className={s.statusText}>{statusLabel}</span>
            </span>
            <span className={s.sep} aria-hidden="true">·</span>
          </>
        ) : null}
        <span className={s.steps} title={stepTitle}>{stepText}</span>
        {running ? (
          <>
            <span className={s.sep} aria-hidden="true">·</span>
            <LiveStopwatch
              running={running}
              turnStartedAt={turnStartedAt}
              overrideMs={elapsedMsOverride}
            />
          </>
        ) : null}
        {avgTps !== undefined ? (
          <>
            <span className={`${s.sep} ${s.tpsSep}`} aria-hidden="true">·</span>
            <span className={s.tps} data-testid="telemetry-tps">
              {Math.round(avgTps)} tok/s
            </span>
          </>
        ) : null}
      </div>

      <div className={s.right}>
        {totalTokens !== undefined ? (
          <span className={s.tokens} data-testid="telemetry-tokens">
            {formatCompactTokens(totalTokens)}
            <span className={s.tokensUnit}> tok</span>
          </span>
        ) : null}
        {cacheHitPct !== undefined ? (
          <>
            {totalTokens !== undefined ? <span className={s.sep} aria-hidden="true">·</span> : null}
            <span className={s.cache} data-testid="telemetry-cache">
              <span className={s.cachePrefix}>缓存 </span>
              {cacheHitPct}%
            </span>
          </>
        ) : null}
        {telemetry.contextUsage ? (
          <ContextCapsulePopover
            usage={telemetry.contextUsage}
            telemetry={telemetry}
            cacheHitPct={cacheHitPct}
            avgTps={avgTps}
          />
        ) : null}
        <button
          type="button"
          className={s.collapseBtn}
          onClick={handleCollapse}
          aria-label="折叠状态条"
          title="折叠状态条"
          data-testid="telemetry-collapse-btn"
        >
          <CtrlChevronDownIcon size={12} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
