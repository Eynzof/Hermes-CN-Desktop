import type {
  TraceLane,
  TraceRoleFilter,
  TraceSessionView,
  TraceSpan,
  TraceSpanKind,
  TraceViewMode,
  WaterfallBar,
  WaterfallLayout,
} from "./trace-types";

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

export function computeWaterfallLayout(
  view: TraceSessionView,
  mode: TraceViewMode,
  isWide: boolean,
  visibleSpanIds?: ReadonlySet<string>,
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

  let targetSpans = view.spans.filter((s) => !visibleSpanIds || visibleSpanIds.has(s.spanId));
  if (mode === "subagent") {
    const subIds = new Set(targetSpans.filter((s) => s.kind === "subagent").map((s) => s.spanId));
    targetSpans = targetSpans.filter(
      (s) => s.kind === "subagent" || (s.parentSpanId && subIds.has(s.parentSpanId)),
    );
  }
  if (targetSpans.length === 0) {
    return { lanes, bars: [], ticks: [{ label: "0.0s", pct: 0 }], totalMs: 0 };
  }

  const mapVisualLane = (lane: TraceLane): TraceLane => (!isWide && lane === "subagent" ? "tool" : lane);

  if (mode === "call") {
    const count = targetSpans.length;
    const stepPct = 100 / count;
    const bars = targetSpans.map<WaterfallBar>((s, idx) => ({
      spanId: s.spanId,
      lane: s.lane,
      visualLane: mapVisualLane(s.lane),
      kind: s.kind,
      leftPct: idx * stepPct,
      widthPct: Math.max(2, stepPct - 0.6),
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
    return { lanes, bars, ticks, totalMs: view.kpi.totalDurationMs };
  }

  if (mode === "turn") {
    const activeTurns = [...new Set(targetSpans.map((s) => Math.max(1, s.turnIndex)))].sort((a, b) => a - b);
    const turnCount = Math.max(1, activeTurns.length);
    const slotPct = 100 / turnCount;
    const bars: WaterfallBar[] = [];
    activeTurns.forEach((tIdx, tPos) => {
      const group = targetSpans.filter((s) => Math.max(1, s.turnIndex) === tIdx);
      const stepPct = (slotPct - 1.5) / Math.max(1, group.length);
      group.forEach((s, idx) => {
        bars.push({
          spanId: s.spanId,
          lane: s.lane,
          visualLane: mapVisualLane(s.lane),
          kind: s.kind,
          leftPct: tPos * slotPct + idx * stepPct,
          widthPct: Math.max(2, stepPct - 0.4),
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
    return { lanes, bars, ticks, totalMs: view.kpi.totalDurationMs };
  }

  // Duration / Subagent real-time waterfall (compress inter-turn idle gaps)
  const turnOffsets = new Map<number, { baseStart: number; virtualOffset: number }>();
  let virtualCursor = 0;
  const distinctTurns = [...new Set(targetSpans.map((s) => s.turnIndex))].sort((a, b) => a - b);
  for (const tIdx of distinctTurns) {
    const group = targetSpans.filter((s) => s.turnIndex === tIdx);
    const minS = Math.min(...group.map((s) => s.startedAtMs));
    const maxE = Math.max(...group.map((s) => s.endedAtMs));
    turnOffsets.set(tIdx, { baseStart: minS, virtualOffset: virtualCursor });
    virtualCursor += Math.max(200, maxE - minS) + (tIdx === 0 ? 150 : 300);
  }
  const totalVirtualMs = Math.max(1, virtualCursor - 300);

  const bars = targetSpans.map<WaterfallBar>((s) => {
    const off = turnOffsets.get(s.turnIndex) ?? { baseStart: s.startedAtMs, virtualOffset: 0 };
    const relStart = off.virtualOffset + Math.max(0, s.startedAtMs - off.baseStart);
    const visualDur = Math.max(s.durationMs, totalVirtualMs * 0.025);
    const leftPct = Math.min(97, (relStart / totalVirtualMs) * 100);
    const widthPct = Math.min(100 - leftPct, Math.max(2.4, (visualDur / totalVirtualMs) * 100));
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

  const displayTotalMs = mode === "subagent" ? totalVirtualMs : Math.max(view.kpi.totalDurationMs, totalVirtualMs);
  const fmtSec = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
  const ticks = isWide
    ? [0, 0.2, 0.4, 0.6, 0.8, 1].map((r) => ({ label: fmtSec(displayTotalMs * r), pct: Math.round(r * 100) }))
    : [
        { label: "0.0s", pct: 0 },
        { label: fmtSec(displayTotalMs), pct: 100 },
      ];

  return { lanes, bars, ticks, totalMs: displayTotalMs };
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
