import { formatDurationMs } from "./format";
import type {
  TraceLane,
  TraceRoleFilter,
  TraceSessionView,
  TraceSpan,
  TraceSpanKind,
  TraceViewMode,
  WaterfallBar,
  WaterfallGapBreak,
  WaterfallLayout,
} from "./trace-types";

const IDLE_GAP_THRESHOLD_MS = 5_000;

export function matchesRoleFilter(span: TraceSpan, role: TraceRoleFilter): boolean {
  if (role === "all") return true;
  if (role === "context") return span.kind === "context_inject" || span.kind === "user";
  if (role === "model") return span.kind === "generation";
  if (role === "tool") return span.kind === "tool";
  return span.kind === "subagent";
}

export function filterTraceSpans(
  spans: readonly TraceSpan[],
  role: TraceRoleFilter,
  query: string,
): TraceSpan[] {
  const q = query.trim().toLowerCase();
  return spans.filter((span) => {
    if (!matchesRoleFilter(span, role)) return false;
    if (!q) return true;
    const haystack = [
      span.name,
      span.badgeLabel,
      span.summary,
      span.toolName,
      span.toolArgsRaw,
      span.toolOutput,
      span.reasoning,
      span.outputText,
      span.model,
      span.spanId,
      span.toolCallId,
      span.subagentGoal,
      span.contextText,
    ]
      .filter(Boolean)
      .join("\n")
      .toLowerCase();
    return haystack.includes(q);
  });
}

function ttftRatio(span: TraceSpan): number {
  if (span.kind !== "generation" || !span.ttftMs || span.durationMs <= 0) return 0;
  return Math.min(70, Math.max(12, (span.ttftMs / span.durationMs) * 100));
}

function formatAxisTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0.0s";
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return formatDurationMs(ms);
}

export function computeWaterfallLayout(
  view: TraceSessionView,
  mode: TraceViewMode,
  isWide: boolean,
  visibleSpanIds?: ReadonlySet<string>,
  focusedTurn?: number | null,
): WaterfallLayout {
  const lanes: Array<{ id: TraceLane; label: string }> = isWide
    ? [
        { id: "input", label: "输入" },
        { id: "model", label: "模型" },
        { id: "tool", label: "工具" },
        { id: "subagent", label: "子调用" },
      ]
    : [
        { id: "input", label: "输入" },
        { id: "model", label: "模型" },
        { id: "tool", label: "工具" },
      ];

  const activeFocusTurn = focusedTurn ?? null;
  let targetSpans = view.spans.filter((s) => !visibleSpanIds || visibleSpanIds.has(s.spanId));
  if (activeFocusTurn !== null) {
    targetSpans = targetSpans.filter((s) => s.turnIndex === activeFocusTurn);
  }
  if (mode === "subagent") {
    const subIds = new Set(targetSpans.filter((s) => s.kind === "subagent").map((s) => s.spanId));
    targetSpans = targetSpans.filter(
      (s) => s.kind === "subagent" || (s.parentSpanId && subIds.has(s.parentSpanId)),
    );
  }
  if (targetSpans.length === 0) {
    return {
      lanes,
      bars: [],
      ticks: [{ label: "0.0s", pct: 0 }],
      totalMs: 0,
      breaks: [],
      foldedIdleMs: 0,
      focusedTurn: activeFocusTurn,
    };
  }

  const mapVisualLane = (lane: TraceLane): TraceLane => (!isWide && lane === "subagent" ? "tool" : lane);

  if (mode === "call") {
    const count = targetSpans.length;
    const stepPct = 100 / count;
    const gapPct = count > 80 ? 0.08 : count > 30 ? 0.2 : 0.45;
    const widthPct = Math.max(0.28, stepPct - gapPct);
    const bars = targetSpans.map<WaterfallBar>((s, idx) => ({
      spanId: s.spanId,
      lane: s.lane,
      visualLane: mapVisualLane(s.lane),
      kind: s.kind,
      leftPct: Math.min(100 - widthPct, idx * stepPct),
      widthPct,
      ttftPct: ttftRatio(s),
      status: s.status,
      label: s.name,
      durationMs: s.durationMs,
      timingEstimated: s.timingEstimated,
    }));
    const ticks = isWide
      ? [
          { label: "#1", pct: 0 },
          { label: `#${Math.max(1, Math.ceil(count / 2))}`, pct: 50 },
          { label: `#${count}`, pct: 100 },
        ]
      : [
          { label: "#1", pct: 0 },
          { label: `#${count}`, pct: 100 },
        ];
    return {
      lanes,
      bars,
      ticks,
      totalMs: view.kpi.totalDurationMs,
      breaks: [],
      foldedIdleMs: 0,
      focusedTurn: activeFocusTurn,
    };
  }

  if (mode === "turn") {
    const activeTurns = [...new Set(targetSpans.map((s) => Math.max(1, s.turnIndex)))].sort((a, b) => a - b);
    const turnCount = Math.max(1, activeTurns.length);
    const slotPct = 100 / turnCount;
    const turnGapPct = turnCount > 1 ? Math.min(1.5, 6 / turnCount) : 0;
    const usableSlotPct = Math.max(1, slotPct - turnGapPct);
    const bars: WaterfallBar[] = [];
    activeTurns.forEach((tIdx, tPos) => {
      const group = targetSpans.filter((s) => Math.max(1, s.turnIndex) === tIdx);
      const stepPct = usableSlotPct / Math.max(1, group.length);
      const innerGap = group.length > 40 ? 0.06 : group.length > 15 ? 0.15 : 0.35;
      const barW = Math.max(0.28, stepPct - innerGap);
      group.forEach((s, idx) => {
        const leftPct = Math.min(100 - barW, tPos * slotPct + idx * stepPct);
        bars.push({
          spanId: s.spanId,
          lane: s.lane,
          visualLane: mapVisualLane(s.lane),
          kind: s.kind,
          leftPct,
          widthPct: Math.min(100 - leftPct, barW),
          ttftPct: ttftRatio(s),
          status: s.status,
          label: s.name,
          durationMs: s.durationMs,
          timingEstimated: s.timingEstimated,
        });
      });
    });
    const ticks = activeTurns.map((tIdx, pos) => ({
      label: `第 ${tIdx} 轮`,
      pct: Math.round((pos / turnCount) * 100),
    }));
    return {
      lanes,
      bars,
      ticks,
      totalMs: view.kpi.totalDurationMs,
      breaks: [],
      foldedIdleMs: 0,
      focusedTurn: activeFocusTurn,
    };
  }

  // Duration / Subagent real-time waterfall with active-time compression:
  // Any idle gap > 5s (inter-turn human waits or intra-turn approval pauses) is folded
  // into a narrow dashed break marker so active execution spreads cleanly across 100%.
  const laneCounts = new Map<TraceLane, number>();
  for (const s of targetSpans) {
    const vl = mapVisualLane(s.lane);
    laneCounts.set(vl, (laneCounts.get(vl) ?? 0) + 1);
  }
  const maxLaneCount = Math.max(1, ...laneCounts.values());
  const minBarPct = maxLaneCount > 80 ? 0.35 : maxLaneCount > 40 ? 0.55 : maxLaneCount > 18 ? 0.95 : 1.6;

  const systemSpans = targetSpans.filter((s) => s.turnIndex === 0);
  const timedSpans = targetSpans.filter((s) => s.turnIndex > 0);

  if (timedSpans.length === 0) {
    const bars = systemSpans.map<WaterfallBar>((s) => ({
      spanId: s.spanId,
      lane: s.lane,
      visualLane: mapVisualLane(s.lane),
      kind: s.kind,
      leftPct: 0,
      widthPct: Math.max(minBarPct, 4),
      ttftPct: 0,
      status: s.status,
      label: s.name,
      durationMs: s.durationMs,
      timingEstimated: s.timingEstimated,
    }));
    return {
      lanes,
      bars,
      ticks: [{ label: "0.0s", pct: 0 }],
      totalMs: 0,
      breaks: [],
      foldedIdleMs: 0,
      focusedTurn: activeFocusTurn,
    };
  }

  const rawIntervals = timedSpans
    .map((s) => ({ start: s.startedAtMs, end: Math.max(s.startedAtMs + 1, s.endedAtMs) }))
    .sort((a, b) => a.start - b.start);

  interface ActiveCluster {
    start: number;
    end: number;
    virtualStart: number;
  }
  const clusters: ActiveCluster[] = [];
  for (const iv of rawIntervals) {
    const prev = clusters[clusters.length - 1];
    if (!prev || iv.start - prev.end > IDLE_GAP_THRESHOLD_MS) {
      clusters.push({ start: iv.start, end: iv.end, virtualStart: 0 });
    } else if (iv.end > prev.end) {
      prev.end = iv.end;
    }
  }

  const rawActiveMs = Math.max(
    150,
    clusters.reduce((sum, c) => sum + Math.max(150, c.end - c.start), 0),
  );
  const gapCount = Math.max(0, clusters.length - 1);
  const breakSlotMs =
    gapCount > 0
      ? Math.max(120, Math.min(Math.round(rawActiveMs * 0.028), Math.round((rawActiveMs * 0.18) / gapCount)))
      : 0;
  const sysLeadMs = systemSpans.length > 0 ? Math.max(100, Math.round(rawActiveMs * 0.024)) : 0;

  let virtualCursor = sysLeadMs;
  let foldedIdleMs = 0;
  const breakPositions: Array<{ virtualMs: number; gapMs: number }> = [];

  for (let i = 0; i < clusters.length; i += 1) {
    const cluster = clusters[i]!;
    if (i > 0) {
      const gapMs = cluster.start - clusters[i - 1]!.end;
      foldedIdleMs += gapMs;
      breakPositions.push({ virtualMs: virtualCursor + breakSlotMs / 2, gapMs });
      virtualCursor += breakSlotMs;
    }
    cluster.virtualStart = virtualCursor;
    virtualCursor += Math.max(150, cluster.end - cluster.start);
  }

  const totalVirtualMs = Math.max(1, virtualCursor);
  const breaks: WaterfallGapBreak[] = breakPositions.map((bp) => ({
    pct: Number(((bp.virtualMs / totalVirtualMs) * 100).toFixed(3)),
    gapMs: bp.gapMs,
  }));

  const findCluster = (ts: number): ActiveCluster => {
    let lo = 0;
    let hi = clusters.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const c = clusters[mid]!;
      if (ts < c.start) hi = mid - 1;
      else if (ts > c.end) lo = mid + 1;
      else return c;
    }
    return clusters[Math.max(0, Math.min(clusters.length - 1, hi))]!;
  };

  const bars = targetSpans.map<WaterfallBar>((s) => {
    if (s.turnIndex === 0) {
      return {
        spanId: s.spanId,
        lane: s.lane,
        visualLane: mapVisualLane(s.lane),
        kind: s.kind,
        leftPct: 0,
        widthPct: Math.max(minBarPct, Math.min(2.2, (sysLeadMs * 0.7 / totalVirtualMs) * 100)),
        ttftPct: 0,
        status: s.status,
        label: s.name,
        durationMs: s.durationMs,
        timingEstimated: s.timingEstimated,
      };
    }
    const cluster = findCluster(s.startedAtMs);
    const virtStart = cluster.virtualStart + Math.max(0, s.startedAtMs - cluster.start);
    const spanDurMs = Math.max(0, Math.max(s.durationMs, s.endedAtMs - s.startedAtMs));
    const leftPct = Math.min(100 - minBarPct, Math.max(0, (virtStart / totalVirtualMs) * 100));
    const widthPct = Math.min(100 - leftPct, Math.max(minBarPct, (spanDurMs / totalVirtualMs) * 100));
    return {
      spanId: s.spanId,
      lane: s.lane,
      visualLane: mapVisualLane(s.lane),
      kind: s.kind,
      leftPct,
      widthPct,
      ttftPct: ttftRatio(s),
      status: s.status,
      label: s.name,
      durationMs: s.durationMs,
      timingEstimated: s.timingEstimated,
    };
  });

  const displayTotalMs =
    breaks.length > 0 || activeFocusTurn !== null || mode === "subagent"
      ? rawActiveMs
      : Math.max(view.kpi.totalDurationMs, rawActiveMs);

  const ticks = isWide
    ? [0, 0.25, 0.5, 0.75, 1].map((r) => ({
        label: r === 0 ? "0.0s" : formatAxisTime(displayTotalMs * r),
        pct: Math.round(r * 100),
      }))
    : [
        { label: "0.0s", pct: 0 },
        { label: formatAxisTime(displayTotalMs), pct: 100 },
      ];

  return {
    lanes,
    bars,
    ticks,
    totalMs: displayTotalMs,
    breaks,
    foldedIdleMs,
    focusedTurn: activeFocusTurn,
  };
}

// ── OTLP & Langfuse JSON Exporters ───────────────────────────────────────────

function deterministicHex(seed: string, length: number): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let out = "";
  let round = 0;
  while (out.length < length) {
    const input = `${seed}:${round}`;
    for (let i = 0; i < input.length; i += 1) {
      h1 ^= input.charCodeAt(i);
      h1 = Math.imul(h1, 0x01000193) >>> 0;
      h2 ^= input.charCodeAt(i) + i;
      h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
    }
    out += h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
    round += 1;
  }
  return out.slice(0, length);
}

export function langfuseObservationType(kind: TraceSpanKind): "SPAN" | "GENERATION" | "TOOL" | "AGENT" | "EVENT" {
  switch (kind) {
    case "generation": return "GENERATION";
    case "tool": return "TOOL";
    case "subagent": return "AGENT";
    case "context_inject": return "EVENT";
    default: return "SPAN";
  }
}

export function otelOperationName(kind: TraceSpanKind): string {
  switch (kind) {
    case "generation": return "chat";
    case "tool": return "execute_tool";
    case "subagent": return "invoke_agent";
    case "context_inject": return "gen_ai.client.context";
    default: return "invoke_agent";
  }
}

function otlpAttr(key: string, value: string | number | boolean) {
  if (typeof value === "number") {
    return Number.isInteger(value)
      ? { key, value: { intValue: String(value) } }
      : { key, value: { doubleValue: value } };
  }
  if (typeof value === "boolean") return { key, value: { boolValue: value } };
  return { key, value: { stringValue: value } };
}

/** Standard OpenTelemetry OTLP/JSON export aligned with GenAI Semantic Conventions. */
export function exportTraceToOtlpJson(view: TraceSessionView) {
  const otlpSpans = view.spans.map((span) => {
    const attrs = [
      otlpAttr("gen_ai.conversation.id", view.sessionId),
      otlpAttr("gen_ai.operation.name", otelOperationName(span.kind)),
      otlpAttr("hermes.span.kind", span.kind),
      otlpAttr("hermes.turn.index", span.turnIndex),
      otlpAttr("hermes.step.index", span.stepIndex),
      otlpAttr("hermes.timing.estimated", span.timingEstimated),
    ];
    if (span.model) attrs.push(otlpAttr("gen_ai.request.model", span.model));
    if (span.finishReason) attrs.push(otlpAttr("gen_ai.response.finish_reasons", span.finishReason));
    if (span.toolName) attrs.push(otlpAttr("gen_ai.tool.name", span.toolName));
    if (span.toolCallId) attrs.push(otlpAttr("gen_ai.tool.call.id", span.toolCallId));
    if (span.tokensInput !== undefined) attrs.push(otlpAttr("gen_ai.usage.input_tokens", span.tokensInput));
    if (span.tokensOutput !== undefined) attrs.push(otlpAttr("gen_ai.usage.output_tokens", span.tokensOutput));
    if (span.cacheRead !== undefined) attrs.push(otlpAttr("gen_ai.usage.cache_read_input_tokens", span.cacheRead));
    if (span.cacheWrite !== undefined) attrs.push(otlpAttr("gen_ai.usage.cache_creation_input_tokens", span.cacheWrite));
    if (span.costUsd !== undefined) attrs.push(otlpAttr("gen_ai.usage.cost_usd", span.costUsd));
    if (span.ttftMs !== undefined) attrs.push(otlpAttr("gen_ai.server.time_to_first_token_ms", span.ttftMs));

    return {
      traceId: deterministicHex(`${view.sessionId}:${span.traceId}`, 32),
      spanId: deterministicHex(`${view.sessionId}:${span.spanId}`, 16),
      parentSpanId: span.parentSpanId ? deterministicHex(`${view.sessionId}:${span.parentSpanId}`, 16) : "",
      name: span.name,
      kind: 1,
      startTimeUnixNano: `${span.startedAtMs}000000`,
      endTimeUnixNano: `${span.endedAtMs}000000`,
      attributes: attrs,
      status: {
        code: span.status === "error" ? 2 : 1,
        ...(span.toolError ? { message: span.toolError } : {}),
      },
    };
  });

  return {
    resourceSpans: [
      {
        resource: {
          attributes: [
            otlpAttr("service.name", "hermes-agent-cn-desktop"),
            otlpAttr("gen_ai.conversation.id", view.sessionId),
          ],
        },
        scopeSpans: [
          {
            scope: { name: "hermes.trace.phase1", version: "1.0.7" },
            spans: otlpSpans,
          },
        ],
      },
    ],
  };
}

/** Combined Langfuse + OTLP bundle JSON for one-click frontend export. */
export function exportTraceToLangfuseJson(view: TraceSessionView) {
  return {
    schema: "hermes.trace.v1",
    exportedAt: new Date().toISOString(),
    session: { id: view.sessionId, model: view.kpi.model ?? null, kpi: view.kpi },
    traces: view.turns.map((turn) => ({
      id: turn.traceId,
      sessionId: view.sessionId,
      name: `turn_${turn.turnIndex}`,
      timestamp: new Date(turn.startedAtMs).toISOString(),
      durationMs: turn.durationMs,
      timingEstimated: turn.timingEstimated,
      metadata: {
        turnIndex: turn.turnIndex,
        stepCount: turn.stepCount,
        substepCount: turn.substepCount,
        cacheHitPct: turn.cacheHitPct ?? null,
        costUsd: turn.costUsd ?? null,
      },
    })),
    observations: view.spans.map((span) => ({
      id: span.spanId,
      traceId: span.traceId,
      parentObservationId: span.parentSpanId,
      type: langfuseObservationType(span.kind),
      name: span.name,
      startTime: new Date(span.startedAtMs).toISOString(),
      endTime: new Date(span.endedAtMs).toISOString(),
      durationMs: span.durationMs,
      model: span.model ?? null,
      statusMessage: span.toolError ?? span.status,
      input: span.toolArgs ?? (span.kind === "user" ? span.outputText : undefined),
      output: span.toolOutput ?? span.outputText ?? span.subagentSummary ?? undefined,
      usage:
        span.tokensInput !== undefined || span.tokensOutput !== undefined || span.tokensTotal !== undefined
          ? {
              input: span.tokensInput ?? null,
              output: span.tokensOutput ?? null,
              total: span.tokensTotal ?? null,
              cacheRead: span.cacheRead ?? null,
              cacheWrite: span.cacheWrite ?? null,
              reasoning: span.reasoningTokens ?? null,
            }
          : undefined,
      metadata: {
        kind: span.kind,
        turnIndex: span.turnIndex,
        stepIndex: span.stepIndex,
        timingEstimated: span.timingEstimated,
        ttftMs: span.ttftMs ?? null,
        toolCallId: span.toolCallId ?? null,
        finishReason: span.finishReason ?? null,
      },
    })),
    otlp: exportTraceToOtlpJson(view),
  };
}

export function formatSpanJson(span: TraceSpan): string {
  return JSON.stringify(
    {
      spanId: span.spanId,
      traceId: span.traceId,
      parentSpanId: span.parentSpanId,
      kind: span.kind,
      langfuseType: langfuseObservationType(span.kind),
      otelOperation: otelOperationName(span.kind),
      name: span.name,
      status: span.status,
      turnIndex: span.turnIndex,
      stepIndex: span.stepIndex,
      timing: {
        startedAt: new Date(span.startedAtMs).toISOString(),
        endedAt: new Date(span.endedAtMs).toISOString(),
        durationMs: span.durationMs,
        ttftMs: span.ttftMs ?? null,
        estimated: span.timingEstimated,
      },
      ...(span.toolName
        ? {
            tool: {
              name: span.toolName,
              callId: span.toolCallId ?? null,
              args: span.toolArgs ?? null,
              exitCode: span.toolExitCode ?? null,
              output: span.toolOutput ?? null,
              error: span.toolError ?? null,
            },
          }
        : {}),
      ...(span.kind === "generation"
        ? {
            generation: {
              model: span.model ?? null,
              finishReason: span.finishReason ?? null,
              tokensInput: span.tokensInput ?? null,
              tokensOutput: span.tokensOutput ?? null,
              tokensTotal: span.tokensTotal ?? null,
              cacheRead: span.cacheRead ?? null,
              cacheWrite: span.cacheWrite ?? null,
              costUsd: span.costUsd ?? null,
              parallelToolCalls: span.parallelToolCalls ?? [],
            },
          }
        : {}),
      ...(span.kind === "subagent"
        ? {
            subagent: {
              id: span.subagentId ?? null,
              goal: span.subagentGoal ?? null,
              toolCount: span.subagentToolCount ?? null,
              filesRead: span.subagentFilesRead ?? [],
              filesWritten: span.subagentFilesWritten ?? [],
              summary: span.subagentSummary ?? null,
            },
          }
        : {}),
    },
    null,
    2,
  );
}

export function downloadTraceJson(view: TraceSessionView): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const payload = JSON.stringify(exportTraceToLangfuseJson(view), null, 2);
  const blob = new Blob([payload], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  const safeId = view.sessionId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40) || "session";
  anchor.download = `hermes-trace-${safeId}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}
