import type {
  ContextInventoryResult,
  HermesMessagePart,
  HermesUIMessage,
  SessionDetail,
  SessionMessage,
} from "@hermes/protocol";
import type { ChatMessage } from "@/components/chat/chat-types";
import { orderedGroups } from "@/lib/context-inventory";
import { stableTextHash, type UiTurnStats } from "@/lib/ui-store";
import { mountSubagents } from "./trace-subagents";
import {
  asObject,
  compactLine,
  computeCacheHitPct,
  findLastItem,
  finiteNum,
  inspectToolOutput,
  normalizeEpochMs,
  safeJsonParse,
  summarizeToolRow,
  type TraceContextGroupSummary,
  type TraceModelInput,
  type TraceParallelToolCall,
  type TraceRoleFilter,
  type TraceSessionView,
  type TraceSpan,
  type TraceSpanStatus,
  type TraceTurnView,
} from "./trace-types";

export * from "./trace-types";
export * from "./trace-export";

const RENDERABLE_ROLES = new Set(["user", "assistant", "system", "tool"]);
const METADATA_ONLY_USER_RE = /^\[(?:System|Note):\s.*\]/;
const SYSTEM_REMINDER_RE = /<system-reminder>([\s\S]*?)<\/system-reminder>/gi;

function parseToolCallsFromRow(raw: unknown): TraceParallelToolCall[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item, idx) => {
    const rec = asObject(item) ?? {};
    const fn = asObject(rec.function) ?? {};
    let args: Record<string, unknown> | undefined;
    if (typeof fn.arguments === "string") {
      const parsed = safeJsonParse(fn.arguments);
      args = asObject(parsed) ?? (fn.arguments.trim() ? { raw: fn.arguments } : undefined);
    } else {
      args = asObject(fn.arguments) ?? asObject(rec.arguments) ?? asObject(rec.input);
    }
    return { id: String(rec.id ?? `call_${idx + 1}`), name: String(fn.name ?? rec.name ?? "tool"), args };
  });
}

function buildSystemPromptSpan(
  sessionId: string,
  baseStartMs: number,
  contextInventory?: ContextInventoryResult | null,
  sessionDetail?: SessionDetail | null,
): TraceSpan | null {
  const detailRec = asObject(sessionDetail);
  const rawHash = typeof detailRec?.system_prompt_hash === "string" ? detailRec.system_prompt_hash : undefined;
  const rawPrompt = typeof detailRec?.system_prompt === "string" ? detailRec.system_prompt : undefined;
  const rawTools = Array.isArray(detailRec?.tool_names)
    ? detailRec.tool_names.filter((v): v is string => typeof v === "string")
    : [];

  if (contextInventory && contextInventory.groups.length > 0) {
    const groups = orderedGroups(contextInventory).map<TraceContextGroupSummary>((g) => ({
      id: g.id,
      label: g.label,
      tokens: g.tokens,
      items: g.items.map((item) => ({
        id: item.id,
        kind: item.kind,
        name: item.name,
        tokens: item.tokens,
        hasText: Boolean(item.has_text),
        toolNames: item.tools?.map((t) => t.name),
      })),
    }));
    const promptTokens = groups.filter((g) => g.id !== "conversation").reduce((acc, g) => acc + g.tokens, 0);
    const skillCount = groups
      .filter((g) => g.id === "skills")
      .reduce((acc, g) => acc + g.items.filter((i) => i.kind === "skill").length, 0);
    const toolSchemaCount = groups
      .filter((g) => g.id === "tools" || g.id === "mcp")
      .reduce((acc, g) => acc + g.items.reduce((sum, item) => sum + (item.toolNames?.length ?? 1), 0), 0);
    const hash =
      (rawHash ? rawHash.slice(0, 6) : undefined) ??
      stableTextHash(groups.map((g) => `${g.id}:${g.tokens}:${g.items.length}`).join("|"))?.slice(0, 6) ??
      "frozen";

    const parts = [`#${hash}`];
    if (skillCount > 0) parts.push(`${skillCount} skills`);
    if (toolSchemaCount > 0) parts.push(`${toolSchemaCount} tools`);

    return {
      spanId: "span-sys-prompt", traceId: "session-init", parentSpanId: null,
      sessionId, turnIndex: 0, stepIndex: 0, depth: 0,
      kind: "context_inject", lane: "input", name: "初始系统提示词", badgeLabel: "系统",
      summary: `初始系统提示词 · ${parts.join(" · ")}`, status: "ok",
      startedAtMs: baseStartMs, endedAtMs: baseStartMs, durationMs: 0, timingEstimated: false,
      tokensTotal: promptTokens, contextSubtype: "system_prompt", contextHash: hash,
      contextGroups: groups, contextText: rawPrompt, toolSchemaCount, skillCount,
    };
  }

  if (rawPrompt || rawHash || rawTools.length > 0) {
    const hash = (rawHash ?? stableTextHash(rawPrompt ?? rawTools.join(",")) ?? "frozen").slice(0, 6);
    const estTokens = rawPrompt ? Math.max(1, Math.round(rawPrompt.length / 4)) : undefined;
    const summaryParts = [`#${hash}`];
    if (rawTools.length > 0) summaryParts.push(`${rawTools.length} tools`);
    return {
      spanId: "span-sys-prompt", traceId: "session-init", parentSpanId: null,
      sessionId, turnIndex: 0, stepIndex: 0, depth: 0,
      kind: "context_inject", lane: "input", name: "初始系统提示词", badgeLabel: "系统",
      summary: `初始系统提示词 · ${summaryParts.join(" · ")}`, status: "ok",
      startedAtMs: baseStartMs, endedAtMs: baseStartMs, durationMs: 0, timingEstimated: true,
      tokensTotal: estTokens, contextSubtype: "system_prompt", contextHash: hash,
      contextText: rawPrompt, toolSchemaCount: rawTools.length,
    };
  }
  return null;
}

interface LiveToolTiming {
  startedAt: number;
  completedAt?: number;
  state: "running" | "done" | "error";
  output?: string;
  errorText?: string;
  input?: Record<string, unknown>;
}

function collectLiveToolTimings(
  runtimeMessages?: readonly HermesUIMessage[],
): Map<string, LiveToolTiming> {
  const map = new Map<string, LiveToolTiming>();
  for (const msg of runtimeMessages ?? []) {
    for (const part of msg.parts) {
      if (part.type !== "tool" || !part.startedAt) continue;
      map.set(part.toolCallId, {
        startedAt: part.startedAt,
        completedAt: part.completedAt,
        state: part.state,
        output: typeof part.output === "string" ? part.output : undefined,
        errorText: part.errorText,
        input: asObject(part.input),
      });
    }
  }
  return map;
}

interface ReductionResult {
  spans: TraceSpan[];
  turnMeta: Map<number, { traceId: string; userMessageId?: string; assistantMessageIds: string[] }>;
}

function reduceFromRawMessages(
  sessionId: string,
  rawMessages: readonly SessionMessage[],
  liveTimings: Map<string, LiveToolTiming>,
  defaultModel: string | undefined,
  now: number,
): ReductionResult {
  const spans: TraceSpan[] = [];
  const turnMeta = new Map<number, { traceId: string; userMessageId?: string; assistantMessageIds: string[] }>();
  let turnIndex = 0;
  let stepIndex = 0;
  let currentTraceId = "turn-1";
  let lastGen: TraceSpan | null = null;
  const genByCallId = new Map<string, { genSpan: TraceSpan; call: TraceParallelToolCall }>();

  const ensureTurn = (hint?: string) => {
    if (turnIndex === 0) {
      turnIndex = 1;
      currentTraceId = hint || "turn-1";
      turnMeta.set(turnIndex, { traceId: currentTraceId, assistantMessageIds: [] });
    }
    return turnMeta.get(turnIndex)!;
  };

  for (let i = 0; i < rawMessages.length; i += 1) {
    const row = rawMessages[i]!;
    if (!RENDERABLE_ROLES.has(row.role)) continue;
    if (row.role === "user" && row.content && METADATA_ONLY_USER_RE.test(row.content.trim())) continue;

    const rowTsMs = normalizeEpochMs(row.timestamp, now);
    const nextRow = rawMessages[i + 1];
    const nextRowTsMs = nextRow ? normalizeEpochMs(nextRow.timestamp, rowTsMs) : rowTsMs;
    const isSteer = row.role === "user" && row.display_kind === "steer";
    const isCompressed = row._compressed_summary === true || row.display_kind === "compression_summary";
    const turnHint = typeof (row as Record<string, unknown>).turn_id === "string"
      ? String((row as Record<string, unknown>).turn_id)
      : undefined;

    if (isCompressed || isSteer) {
      const meta = ensureTurn(turnHint);
      stepIndex += 1;
      spans.push({
        spanId: `span-ctx-${row.id}`, traceId: meta.traceId, parentSpanId: null,
        sessionId, turnIndex, stepIndex, depth: 0,
        kind: "context_inject", lane: "input",
        name: isCompressed ? "上下文压缩摘要" : "中途补充指引",
        badgeLabel: "上下文",
        summary: compactLine(row.content, 80) || (isCompressed ? "历史消息压缩摘要" : "中途补充"),
        status: "ok", startedAtMs: rowTsMs, endedAtMs: rowTsMs, durationMs: 0, timingEstimated: false,
        messageId: `stored-${row.id}`, persistedMessageId: row.id,
        tokensTotal: finiteNum(row.token_count),
        contextSubtype: isCompressed ? "compression_summary" : "system_reminder",
        contextText: row.content ?? undefined,
      });
      continue;
    }

    if (row.role === "user") {
      turnIndex += 1;
      stepIndex = 1;
      currentTraceId = turnHint || `turn-${turnIndex}`;
      lastGen = null;
      const msgId = `stored-${row.id}`;
      turnMeta.set(turnIndex, { traceId: currentTraceId, userMessageId: msgId, assistantMessageIds: [] });

      const reminders: string[] = [];
      const cleanUserText = (row.content ?? "").replace(SYSTEM_REMINDER_RE, (_, body: string) => {
        if (body.trim()) reminders.push(body.trim());
        return "";
      }).trim();

      spans.push({
        spanId: `span-user-${row.id}`, traceId: currentTraceId, parentSpanId: null,
        sessionId, turnIndex, stepIndex, depth: 0,
        kind: "user", lane: "input", name: "用户输入", badgeLabel: "用户",
        summary: compactLine(cleanUserText || row.content, 88) || "用户输入",
        status: "ok", startedAtMs: rowTsMs, endedAtMs: rowTsMs, durationMs: 0, timingEstimated: false,
        messageId: msgId, persistedMessageId: row.id,
        outputText: cleanUserText || row.content || undefined, tokensTotal: finiteNum(row.token_count),
      });

      reminders.forEach((reminderText, rIdx) => {
        stepIndex += 1;
        spans.push({
          spanId: `span-reminder-${row.id}-${rIdx}`, traceId: currentTraceId, parentSpanId: null,
          sessionId, turnIndex, stepIndex, depth: 0,
          kind: "context_inject", lane: "input", name: "<system-reminder>", badgeLabel: "上下文",
          summary: `<system-reminder> ${compactLine(reminderText, 70)}`,
          status: "ok", startedAtMs: rowTsMs, endedAtMs: rowTsMs, durationMs: 0, timingEstimated: true,
          tokensTotal: Math.max(1, Math.round(reminderText.length / 4)),
          contextSubtype: "system_reminder", contextText: `<system-reminder>\n${reminderText}\n</system-reminder>`,
        });
      });
      continue;
    }

    if (row.role === "assistant") {
      const meta = ensureTurn(turnHint);
      const msgId = `stored-${row.id}`;
      meta.assistantMessageIds.push(msgId);
      stepIndex += 1;
      const calls = parseToolCallsFromRow(row.tool_calls);
      const reasoning = (row.reasoning_content ?? row.reasoning ?? "").trim() || undefined;
      const contentText = (row.content ?? "").trim() || undefined;
      const deltaMs = nextRowTsMs > rowTsMs && nextRowTsMs - rowTsMs < 300_000 ? nextRowTsMs - rowTsMs : 0;
      const estimatedDuration = deltaMs > 0 ? deltaMs : 800;

      const genSpan: TraceSpan = {
        spanId: `span-gen-${row.id}`, traceId: meta.traceId, parentSpanId: null,
        sessionId, turnIndex, stepIndex, depth: 0,
        kind: "generation", lane: "model", name: defaultModel || "助手回复", badgeLabel: "助手",
        summary: compactLine(contentText, 84) || compactLine(reasoning, 84) || (calls.length ? `调用 ${calls.map((c) => c.name).join("、")}` : "模型响应"),
        status: row.finish_reason === "error" ? "error" : row.finish_reason === "interrupted" ? "interrupted" : "ok",
        startedAtMs: rowTsMs, endedAtMs: rowTsMs + estimatedDuration, durationMs: estimatedDuration, timingEstimated: true,
        messageId: msgId, persistedMessageId: row.id, model: defaultModel,
        finishReason: row.finish_reason ?? (calls.length > 0 ? "tool_calls" : "stop"),
        reasoning, outputText: contentText, parallelToolCalls: calls.length ? calls : undefined,
        tokensTotal: finiteNum(row.token_count),
      };
      spans.push(genSpan);
      lastGen = genSpan;
      for (const call of calls) genByCallId.set(call.id, { genSpan, call });
      continue;
    }

    if (row.role === "tool") {
      const meta = ensureTurn(turnHint);
      stepIndex += 1;
      const toolCallId = row.tool_call_id ?? `stored-tool-${row.id}`;
      const matched = genByCallId.get(toolCallId);
      const parentGen = matched?.genSpan ?? lastGen;
      const liveTiming = liveTimings.get(toolCallId);
      const toolName = row.tool_name ?? matched?.call.name ?? "tool";
      const toolArgs = matched?.call.args ?? liveTiming?.input;
      const inspected = inspectToolOutput(row.content ?? liveTiming?.output);

      let startedAtMs = rowTsMs;
      let endedAtMs = rowTsMs;
      let durationMs = 0;
      let timingEstimated = true;
      if (liveTiming && liveTiming.completedAt && liveTiming.completedAt >= liveTiming.startedAt) {
        startedAtMs = liveTiming.startedAt;
        endedAtMs = liveTiming.completedAt;
        durationMs = endedAtMs - startedAtMs;
        timingEstimated = false;
      } else if (inspected.durationMs !== undefined) {
        durationMs = inspected.durationMs;
        endedAtMs = rowTsMs;
        startedAtMs = Math.max(parentGen?.startedAtMs ?? 0, rowTsMs - durationMs);
        timingEstimated = false;
      } else {
        const parentStart = parentGen?.startedAtMs ?? rowTsMs;
        const fromParent = rowTsMs > parentStart && rowTsMs - parentStart < 300_000 ? rowTsMs - parentStart : 0;
        const toNext = nextRowTsMs > rowTsMs && nextRowTsMs - rowTsMs < 300_000 ? nextRowTsMs - rowTsMs : 0;
        durationMs = toNext > 0 ? toNext : fromParent > 0 ? fromParent : 320;
        startedAtMs = rowTsMs;
        endedAtMs = rowTsMs + durationMs;
      }

      const status: TraceSpanStatus =
        liveTiming?.state === "running" ? "running"
          : inspected.error || row.finish_reason === "error" || liveTiming?.state === "error" ? "error"
            : "ok";

      spans.push({
        spanId: `span-tool-${row.id}`, traceId: meta.traceId, parentSpanId: parentGen?.spanId ?? null,
        sessionId, turnIndex, stepIndex, depth: 0,
        kind: "tool", lane: "tool", name: toolName, badgeLabel: "工具",
        summary: summarizeToolRow(toolName, toolArgs, inspected.output), status,
        startedAtMs, endedAtMs, durationMs, timingEstimated,
        messageId: parentGen?.messageId ?? `stored-tool-${row.id}`, persistedMessageId: row.id,
        toolCallId, toolName, toolArgs, toolArgsRaw: toolArgs ? JSON.stringify(toolArgs, null, 2) : undefined,
        toolOutput: inspected.output, toolOutputTruncated: inspected.truncated,
        toolOutputLineCount: inspected.lineCount, toolTruncatedPath: inspected.truncatedPath,
        toolExitCode: inspected.exitCode, toolError: inspected.error ?? liveTiming?.errorText,
      });
    }
  }
  return { spans, turnMeta };
}

function reduceUiMessagesSegment(
  sessionId: string,
  messages: readonly HermesUIMessage[],
  startTurnIndex: number,
  defaultModel: string | undefined,
  now: number,
): ReductionResult {
  const spans: TraceSpan[] = [];
  const turnMeta = new Map<number, { traceId: string; userMessageId?: string; assistantMessageIds: string[] }>();
  let turnIndex = startTurnIndex;
  let stepIndex = 0;
  let currentTraceId = `turn-${Math.max(1, turnIndex)}`;

  const ensureTurn = (hint?: string) => {
    if (turnIndex === startTurnIndex) {
      turnIndex += 1;
      currentTraceId = hint || `turn-${turnIndex}`;
      turnMeta.set(turnIndex, { traceId: currentTraceId, assistantMessageIds: [] });
    }
    return turnMeta.get(turnIndex)!;
  };

  for (const msg of messages) {
    const createdAt = normalizeEpochMs(msg.createdAt, now);
    const turnHint = msg.metadata?.gatewayTurnId;
    if (msg.role === "user") {
      turnIndex += 1;
      stepIndex = 1;
      currentTraceId = turnHint || `turn-${turnIndex}`;
      turnMeta.set(turnIndex, { traceId: currentTraceId, userMessageId: msg.id, assistantMessageIds: [] });
      const text = msg.parts
        .filter((p): p is Extract<HermesMessagePart, { type: "text" }> => p.type === "text")
        .map((p) => p.text).join("\n").trim();
      spans.push({
        spanId: `span-ui-user-${msg.id}`, traceId: currentTraceId, parentSpanId: null,
        sessionId, turnIndex, stepIndex, depth: 0,
        kind: "user", lane: "input", name: "用户输入", badgeLabel: "用户",
        summary: compactLine(text, 88) || "用户输入", status: "ok",
        startedAtMs: createdAt, endedAtMs: createdAt, durationMs: 0, timingEstimated: false,
        messageId: msg.id, persistedMessageId: finiteNum(msg.metadata?.persistedId), outputText: text || undefined,
      });
      continue;
    }
    if (msg.role !== "assistant") continue;
    const meta = ensureTurn(turnHint);
    meta.assistantMessageIds.push(msg.id);
    const timing = msg.metadata?.timing;
    const usage = msg.metadata?.usage;
    const model = msg.metadata?.model || defaultModel;

    type StepBucket = { reasoning: string[]; texts: string[]; tools: Extract<HermesMessagePart, { type: "tool" }>[] };
    const buckets: StepBucket[] = [];
    let cur: StepBucket = { reasoning: [], texts: [], tools: [] };
    for (const part of msg.parts) {
      if (part.type === "reasoning" && part.text.trim()) {
        if (cur.tools.length) { buckets.push(cur); cur = { reasoning: [], texts: [], tools: [] }; }
        cur.reasoning.push(part.text.trim());
      } else if (part.type === "text" && part.text.trim()) {
        if (cur.tools.length) { buckets.push(cur); cur = { reasoning: [], texts: [], tools: [] }; }
        cur.texts.push(part.text.trim());
      } else if (part.type === "tool") {
        cur.tools.push(part);
      }
    }
    if (cur.reasoning.length || cur.texts.length || cur.tools.length) buckets.push(cur);
    if (!buckets.length) buckets.push({ reasoning: [], texts: [], tools: [] });

    let cursorMs = timing?.startedAt ?? createdAt;
    buckets.forEach((bucket, bIdx) => {
      stepIndex += 1;
      const isLast = bIdx === buckets.length - 1;
      const isFirst = bIdx === 0;
      const firstToolStart = bucket.tools[0]?.startedAt;
      const genStart = cursorMs;
      let genEnd = genStart + 650;
      let timingEstimated = true;
      if (isLast && timing?.completedAt && timing.completedAt >= genStart) {
        genEnd = timing.completedAt;
        timingEstimated = false;
      } else if (firstToolStart && firstToolStart > genStart) {
        genEnd = firstToolStart;
        timingEstimated = false;
      } else if (isLast && msg.status === "streaming") {
        genEnd = Math.max(genStart, now);
        timingEstimated = false;
      }
      const durationMs = Math.max(0, genEnd - genStart);
      const ttftMs = isFirst
        ? (timing?.ttftMs ?? (timing?.firstTokenAt && timing.startedAt ? Math.max(0, timing.firstTokenAt - timing.startedAt) : undefined))
        : undefined;
      const reasoning = bucket.reasoning.join("\n\n") || undefined;
      const outputText = bucket.texts.join("\n\n") || undefined;
      const calls: TraceParallelToolCall[] = bucket.tools.map((t) => ({ id: t.toolCallId, name: t.name, args: asObject(t.input) }));
      const genSpanId = `span-ui-gen-${msg.id}-${bIdx}`;
      const outputForRate = isLast ? (usage?.tokensOutput ?? usage?.tokensCompletion) : undefined;
      const totalDur = isLast ? (timing?.durationMs ?? durationMs) : durationMs;

      spans.push({
        spanId: genSpanId, traceId: meta.traceId, parentSpanId: null,
        sessionId, turnIndex, stepIndex, depth: 0,
        kind: "generation", lane: "model", name: model || "助手回复", badgeLabel: "助手",
        summary: compactLine(outputText, 84) || compactLine(reasoning, 84) || (calls.length ? `调用 ${calls.map((c) => c.name).join("、")}` : "模型推理中…"),
        status: msg.status === "streaming" && isLast && !bucket.tools.length ? "running" : msg.status === "error" && isLast ? "error" : "ok",
        startedAtMs: genStart, firstTokenAtMs: isFirst ? timing?.firstTokenAt : undefined,
        endedAtMs: genEnd, durationMs, ttftMs, timingEstimated,
        messageId: msg.id, persistedMessageId: finiteNum(msg.metadata?.persistedId), model,
        finishReason: isLast ? msg.metadata?.finishReason ?? (calls.length ? "tool_calls" : "stop") : "tool_calls",
        reasoning, outputText, parallelToolCalls: calls.length ? calls : undefined,
        tokensInput: isLast ? usage?.tokensInput : undefined,
        tokensOutput: isLast ? (usage?.tokensOutput ?? usage?.tokensCompletion) : undefined,
        tokensTotal: isLast ? usage?.tokensTotal : undefined,
        cacheRead: isLast ? usage?.cacheRead : undefined,
        cacheWrite: isLast ? usage?.cacheWrite : undefined,
        costUsd: isLast ? finiteNum(msg.metadata?.costUsd) : undefined,
        tokPerSec: outputForRate && totalDur > 0 ? outputForRate / (totalDur / 1000) : undefined,
      });

      let maxToolEnd = genEnd;
      for (const tool of bucket.tools) {
        stepIndex += 1;
        const toolStart = tool.startedAt ?? genEnd;
        const toolEnd = tool.completedAt ?? (tool.state === "running" ? Math.max(toolStart, now) : toolStart + 320);
        const toolEstimated = tool.startedAt == null || (tool.state !== "running" && tool.completedAt == null);
        const rawOut = typeof tool.output === "string" ? tool.output : tool.output != null ? JSON.stringify(tool.output, null, 2) : tool.preview;
        const inspected = inspectToolOutput(rawOut);
        const args = asObject(tool.input);
        spans.push({
          spanId: `span-ui-tool-${msg.id}-${tool.toolCallId}`, traceId: meta.traceId, parentSpanId: genSpanId,
          sessionId, turnIndex, stepIndex, depth: 0,
          kind: "tool", lane: "tool", name: tool.name, badgeLabel: "工具",
          summary: summarizeToolRow(tool.name, args, inspected.output),
          status: tool.state === "running" ? "running" : tool.state === "error" || inspected.error ? "error" : "ok",
          startedAtMs: toolStart, endedAtMs: Math.max(toolStart, toolEnd), durationMs: Math.max(0, toolEnd - toolStart),
          timingEstimated: toolEstimated, messageId: msg.id,
          toolCallId: tool.toolCallId, toolName: tool.name, toolArgs: args,
          toolArgsRaw: args ? JSON.stringify(args, null, 2) : undefined,
          toolOutput: inspected.output, toolOutputTruncated: inspected.truncated,
          toolOutputLineCount: inspected.lineCount, toolTruncatedPath: inspected.truncatedPath,
          toolExitCode: inspected.exitCode, toolError: tool.errorText ?? inspected.error,
        });
        if (toolEnd > maxToolEnd) maxToolEnd = toolEnd;
      }
      cursorMs = maxToolEnd;
    });
  }
  return { spans, turnMeta };
}

function chatMessagesToPseudoUi(messages: readonly ChatMessage[], sessionId: string): HermesUIMessage[] {
  return messages
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map<HermesUIMessage>((m) => {
      const parts: HermesMessagePart[] = [];
      if (m.blocks?.length) {
        for (const block of m.blocks) {
          if (block.type === "reasoning") parts.push({ type: "reasoning", text: block.text });
          else if (block.type === "text") parts.push({ type: "text", text: block.text });
          else if (block.type === "tool") {
            parts.push({
              type: "tool", toolCallId: block.tool.tool_id, name: block.tool.name, state: block.tool.status,
              input: "arguments" in block.tool ? block.tool.arguments : block.tool.context,
              output: block.tool.summary, preview: block.tool.preview, errorText: block.tool.error,
              startedAt: block.tool.startedAt, completedAt: block.tool.completedAt,
            });
          }
        }
      } else {
        if (m.reasoning) parts.push({ type: "reasoning", text: m.reasoning });
        if (m.text) parts.push({ type: "text", text: m.text });
        for (const tool of m.tools ?? []) {
          parts.push({
            type: "tool", toolCallId: tool.tool_id, name: tool.name, state: tool.status,
            input: tool.arguments ?? tool.context, output: tool.summary, preview: tool.preview,
            errorText: tool.error, startedAt: tool.startedAt, completedAt: tool.completedAt,
          });
        }
      }
      return {
        id: m.id, sessionId, role: m.role === "user" ? "user" : "assistant",
        createdAt: m.createdAt, status: m.status ?? "complete", parts,
        metadata: {
          persistedId: m.rowId, model: m.stats?.model, finishReason: m.stats?.finishReason, costUsd: m.stats?.costUsd,
          timing: m.stats ? { ttftMs: m.stats.ttftMs, durationMs: m.stats.durationMs } : undefined,
          usage: m.stats ? {
            tokensInput: m.stats.tokensInput, tokensOutput: m.stats.tokensOutput, tokensTotal: m.stats.tokensTotal,
            cacheRead: m.stats.cacheRead, cacheWrite: m.stats.cacheWrite, apiCalls: m.stats.apiCalls,
          } : undefined,
        },
      };
    });
}

function sumDefined(values: ReadonlyArray<number | undefined>): number | undefined {
  let sum = 0;
  let found = false;
  for (const v of values) {
    if (typeof v === "number" && Number.isFinite(v)) { sum += v; found = true; }
  }
  return found ? sum : undefined;
}

export function buildTraceSessionView(input: TraceModelInput): TraceSessionView {
  const now = input.now ?? Date.now();
  const defaultModel = input.sessionUsage?.model || input.sessionDetail?.model || undefined;
  const liveTimings = collectLiveToolTimings(input.runtimeMessages);

  let spans: TraceSpan[] = [];
  let turnMeta = new Map<number, { traceId: string; userMessageId?: string; assistantMessageIds: string[] }>();

  if (input.rawMessages && input.rawMessages.length > 0) {
    const reduced = reduceFromRawMessages(input.sessionId, input.rawMessages, liveTimings, defaultModel, now);
    spans = reduced.spans;
    turnMeta = reduced.turnMeta;
    if (input.isLiveSession && input.runtimeMessages?.length) {
      const persistedUsers = [...turnMeta.values()].filter((m) => Boolean(m.userMessageId)).length;
      const runtimeUsers: number[] = [];
      input.runtimeMessages.forEach((m, idx) => { if (m.role === "user") runtimeUsers.push(idx); });
      if (runtimeUsers.length > persistedUsers) {
        const tail = reduceUiMessagesSegment(
          input.sessionId, input.runtimeMessages.slice(runtimeUsers[persistedUsers] ?? 0),
          turnMeta.size, defaultModel, now,
        );
        spans.push(...tail.spans);
        for (const [k, v] of tail.turnMeta) turnMeta.set(k, v);
      }
    }
  } else if (input.runtimeMessages && input.runtimeMessages.length > 0) {
    ({ spans, turnMeta } = reduceUiMessagesSegment(input.sessionId, input.runtimeMessages, 0, defaultModel, now));
  } else if (input.chatMessages && input.chatMessages.length > 0) {
    const pseudo = chatMessagesToPseudoUi(input.chatMessages, input.sessionId);
    ({ spans, turnMeta } = reduceUiMessagesSegment(input.sessionId, pseudo, 0, defaultModel, now));
  }

  // Enrich turns & generation spans with local UiTurnStats
  const turnStatsList = input.turnStats ?? [];
  const usedStats = new Set<number>();
  const statsByTurn = new Map<number, UiTurnStats>();
  for (const [tIdx, meta] of turnMeta) {
    let hit = turnStatsList.findIndex((st, i) => !usedStats.has(i) && st.metadata?.gatewayTurnId === meta.traceId);
    if (hit === -1) hit = turnStatsList.findIndex((st, i) => !usedStats.has(i) && st.turnIndex === tIdx);
    if (hit !== -1) { usedStats.add(hit); statsByTurn.set(tIdx, turnStatsList[hit]!); }
  }

  for (const [tIdx, stat] of statsByTurn) {
    const turnGens = spans.filter((s) => s.turnIndex === tIdx && s.kind === "generation");
    const firstGen = turnGens[0];
    const lastGen = turnGens.at(-1);
    if (firstGen && stat.ttftMs !== undefined) {
      firstGen.ttftMs = stat.ttftMs;
      if (stat.startedAt) firstGen.startedAtMs = stat.startedAt;
      if (stat.firstTokenAt) firstGen.firstTokenAtMs = stat.firstTokenAt;
    }
    if (lastGen) {
      if (stat.model) lastGen.model = stat.model;
      if (stat.provider) lastGen.provider = stat.provider;
      if (stat.finishReason) lastGen.finishReason = stat.finishReason;
      if (stat.tokensInput !== undefined) lastGen.tokensInput = stat.tokensInput;
      if (stat.tokensOutput !== undefined) lastGen.tokensOutput = stat.tokensOutput;
      if (stat.tokensTotal !== undefined) lastGen.tokensTotal = stat.tokensTotal;
      if (stat.cacheRead !== undefined) lastGen.cacheRead = stat.cacheRead;
      if (stat.cacheWrite !== undefined) lastGen.cacheWrite = stat.cacheWrite;
      if (stat.reasoningTokens !== undefined) lastGen.reasoningTokens = stat.reasoningTokens;
      if (stat.costUsd !== undefined) lastGen.costUsd = stat.costUsd;
      if (stat.ttftMs !== undefined && lastGen.ttftMs === undefined) lastGen.ttftMs = stat.ttftMs;
      if (turnGens.length === 1 && stat.durationMs !== undefined) {
        lastGen.durationMs = stat.durationMs;
        if (stat.startedAt) lastGen.startedAtMs = stat.startedAt;
        lastGen.endedAtMs = stat.completedAt ?? lastGen.startedAtMs + stat.durationMs;
        lastGen.timingEstimated = false;
      }
      const effDur = stat.durationMs ?? lastGen.durationMs;
      if (stat.tokensOutput && effDur > 0) lastGen.tokPerSec = stat.tokensOutput / (effDur / 1000);
    }
  }

  if ((input.subagents?.length ?? 0) > 0 || (input.cliDelegations?.length ?? 0) > 0) {
    mountSubagents(input.sessionId, spans, input.subagents ?? [], input.cliDelegations ?? [], now);
  }

  const stepCounters = new Map<number, number>();
  for (const span of spans) {
    if (span.turnIndex <= 0) continue;
    const next = (stepCounters.get(span.turnIndex) ?? 0) + 1;
    stepCounters.set(span.turnIndex, next);
    span.stepIndex = next;
  }

  const turnIndices = [...new Set(spans.map((s) => s.turnIndex).filter((n) => n > 0))].sort((a, b) => a - b);
  const turns: TraceTurnView[] = [];
  for (const tIdx of turnIndices) {
    const tSpans = spans.filter((s) => s.turnIndex === tIdx);
    const stat = statsByTurn.get(tIdx);
    const meta = turnMeta.get(tIdx);

    let cursor = tSpans[0]?.startedAtMs ?? now;
    for (const s of tSpans) {
      if (s.depth > 0) continue;
      if (s.timingEstimated && s.kind !== "user" && s.kind !== "context_inject") {
        if (s.startedAtMs < cursor) s.startedAtMs = cursor;
        s.endedAtMs = s.startedAtMs + Math.max(120, s.durationMs);
        s.durationMs = s.endedAtMs - s.startedAtMs;
        cursor = s.endedAtMs;
      } else if (s.endedAtMs > cursor) {
        cursor = s.endedAtMs;
      }
    }

    const startedAtMs = Math.min(...tSpans.map((s) => s.startedAtMs));
    const endedAtMs = Math.max(...tSpans.map((s) => s.endedAtMs));
    const durationMs = stat?.durationMs ?? Math.max(0, endedAtMs - startedAtMs);
    const allEstimated = tSpans
      .filter((s) => s.kind === "generation" || s.kind === "tool" || s.kind === "subagent")
      .every((s) => s.timingEstimated);

    const lastGen = findLastItem(tSpans, (s) => s.kind === "generation");
    const tokensInput = stat?.tokensInput ?? lastGen?.tokensInput;
    const tokensOutput = stat?.tokensOutput ?? lastGen?.tokensOutput;
    const tokensTotal = stat?.tokensTotal ?? lastGen?.tokensTotal ??
      (tokensInput !== undefined || tokensOutput !== undefined ? (tokensInput ?? 0) + (tokensOutput ?? 0) : undefined);
    const cacheRead = stat?.cacheRead ?? lastGen?.cacheRead;
    const cacheWrite = stat?.cacheWrite ?? lastGen?.cacheWrite;

    turns.push({
      traceId: meta?.traceId ?? `turn-${tIdx}`, turnIndex: tIdx,
      userMessageId: meta?.userMessageId, assistantMessageIds: meta?.assistantMessageIds ?? [],
      startedAtMs, endedAtMs: Math.max(endedAtMs, startedAtMs + durationMs), durationMs,
      timingEstimated: stat?.durationMs !== undefined ? false : allEstimated,
      stepCount: tSpans.length, substepCount: tSpans.filter((s) => s.depth > 0).length,
      tokensInput, tokensOutput, tokensTotal, cacheRead, cacheWrite,
      cacheHitPct: computeCacheHitPct(cacheRead, tokensInput, cacheWrite),
      ttftMs: stat?.ttftMs ?? lastGen?.ttftMs, tokPerSec: lastGen?.tokPerSec,
      costUsd: stat?.costUsd ?? lastGen?.costUsd, model: stat?.model ?? lastGen?.model ?? defaultModel,
      spanIds: tSpans.map((s) => s.spanId),
    });
  }

  const earliestMs = spans[0]?.startedAtMs ?? normalizeEpochMs(input.sessionDetail?.started_at, now);
  const systemSpan = buildSystemPromptSpan(input.sessionId, earliestMs, input.contextInventory, input.sessionDetail);
  const allSpans = systemSpan ? [systemSpan, ...spans] : spans;
  const spanById: Record<string, TraceSpan> = {};
  for (const s of allSpans) spanById[s.spanId] = s;

  const kpiInput = finiteNum(input.sessionUsage?.input ?? input.sessionUsage?.prompt) ??
    finiteNum(input.sessionDetail?.input_tokens) ?? sumDefined(turns.map((t) => t.tokensInput));
  const kpiOutput = finiteNum(input.sessionUsage?.output ?? input.sessionUsage?.completion) ??
    finiteNum(input.sessionDetail?.output_tokens) ?? sumDefined(turns.map((t) => t.tokensOutput));
  const kpiTotal = finiteNum(input.sessionUsage?.total) ??
    (kpiInput !== undefined || kpiOutput !== undefined ? (kpiInput ?? 0) + (kpiOutput ?? 0) : undefined) ??
    sumDefined(turns.map((t) => t.tokensTotal));
  const kpiCacheRead = finiteNum(input.sessionUsage?.cache_read) ??
    finiteNum(input.sessionDetail?.cache_read_tokens) ?? sumDefined(turns.map((t) => t.cacheRead));
  const kpiCacheWrite = finiteNum(input.sessionUsage?.cache_write) ?? sumDefined(turns.map((t) => t.cacheWrite));
  const kpiCostUsd = finiteNum(input.sessionUsage?.cost_usd) ??
    finiteNum(input.sessionDetail?.actual_cost_usd) ?? finiteNum(input.sessionDetail?.estimated_cost_usd) ??
    sumDefined(turns.map((t) => t.costUsd));

  const roleCounts: Record<TraceRoleFilter, number> = {
    all: allSpans.length,
    context: allSpans.filter((s) => s.kind === "context_inject" || s.kind === "user").length,
    model: allSpans.filter((s) => s.kind === "generation").length,
    tool: allSpans.filter((s) => s.kind === "tool").length,
    subagent: allSpans.filter((s) => s.kind === "subagent").length,
  };

  return {
    sessionId: input.sessionId, systemSpan, turns, spans: allSpans, spanById,
    kpi: {
      turnCount: turns.length, stepCount: spans.length,
      substepCount: turns.reduce((acc, t) => acc + t.substepCount, 0),
      totalDurationMs: turns.reduce((acc, t) => acc + t.durationMs, 0),
      timingEstimated: turns.length > 0 && turns.every((t) => t.timingEstimated),
      totalTokens: kpiTotal, inputTokens: kpiInput, outputTokens: kpiOutput,
      cacheReadTokens: kpiCacheRead, cacheWriteTokens: kpiCacheWrite,
      cacheHitPct: computeCacheHitPct(kpiCacheRead, kpiInput, kpiCacheWrite, finiteNum(input.sessionUsage?.cache_hit_pct)),
      totalCostUsd: kpiCostUsd, model: defaultModel,
    },
    roleCounts,
    hasSubagents: roleCounts.subagent > 0,
    contextInventoryAvailable: Boolean(input.contextInventory && input.contextInventory.groups.length > 0),
  };
}
