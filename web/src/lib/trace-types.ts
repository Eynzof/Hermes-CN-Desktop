import { z } from "zod";
import {
  SessionMessage,
  type ContextInventoryResult,
  type HermesUIMessage,
  type SessionDetail,
  type SessionUsageResult,
} from "@hermes/protocol";
import type { ChatMessage } from "@/components/chat/chat-types";
import { withProfileQuery } from "@/lib/session-profile";
import { toolResultError } from "@/lib/tool-result";
import { fetchJSON } from "@/lib/transport";
import type { UiTurnStats } from "@/lib/ui-store";
import type { CliDelegationEntry } from "@/stores/cli-delegations";
import type { SubagentProgress } from "@/stores/subagents";

export type TraceSpanKind = "turn" | "context_inject" | "generation" | "tool" | "subagent" | "user";
export type TraceSpanStatus = "running" | "ok" | "error" | "interrupted";
export type TraceLane = "input" | "model" | "tool" | "subagent";
export type TraceRoleFilter = "all" | "context" | "model" | "tool" | "subagent";
export type TraceViewMode = "duration" | "turn" | "call" | "subagent";

export interface TraceContextGroupSummary {
  id: string;
  label: string;
  tokens: number;
  items: Array<{
    id: string;
    kind: string;
    name: string;
    tokens: number;
    hasText: boolean;
    toolNames?: string[];
  }>;
}

export interface TraceParallelToolCall {
  id: string;
  name: string;
  args?: Record<string, unknown>;
}

export interface TraceSpan {
  spanId: string;
  traceId: string;
  parentSpanId: string | null;
  sessionId: string;
  turnIndex: number;
  stepIndex: number;
  depth: number;
  kind: TraceSpanKind;
  lane: TraceLane;
  name: string;
  badgeLabel: string;
  summary: string;
  status: TraceSpanStatus;

  startedAtMs: number;
  firstTokenAtMs?: number;
  endedAtMs: number;
  durationMs: number;
  ttftMs?: number;
  timingEstimated: boolean;

  messageId?: string;
  persistedMessageId?: number;
  toolCallId?: string;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  toolArgsRaw?: string;
  toolOutput?: string;
  toolOutputTruncated?: boolean;
  toolOutputLineCount?: number;
  toolTruncatedPath?: string;
  toolExitCode?: number;
  toolError?: string;

  model?: string;
  provider?: string;
  finishReason?: string;
  reasoning?: string;
  outputText?: string;
  parallelToolCalls?: TraceParallelToolCall[];
  tokensInput?: number;
  tokensOutput?: number;
  tokensTotal?: number;
  cacheRead?: number;
  cacheWrite?: number;
  reasoningTokens?: number;
  tokPerSec?: number;
  costUsd?: number;

  contextSubtype?: "system_prompt" | "system_reminder" | "compression_summary";
  contextHash?: string;
  contextGroups?: TraceContextGroupSummary[];
  contextText?: string;
  toolSchemaCount?: number;
  skillCount?: number;

  subagentId?: string;
  subagentGoal?: string;
  subagentToolCount?: number;
  subagentFilesRead?: string[];
  subagentFilesWritten?: string[];
  subagentSummary?: string;
  subagentChildSpanCount?: number;
  subagentStream?: Array<{ at: number; kind: string; text: string; isError?: boolean }>;
}

export interface TraceTurnView {
  traceId: string;
  turnIndex: number;
  userMessageId?: string;
  assistantMessageIds: string[];
  startedAtMs: number;
  endedAtMs: number;
  durationMs: number;
  timingEstimated: boolean;
  stepCount: number;
  substepCount: number;
  tokensInput?: number;
  tokensOutput?: number;
  tokensTotal?: number;
  cacheRead?: number;
  cacheWrite?: number;
  cacheHitPct?: number;
  ttftMs?: number;
  tokPerSec?: number;
  costUsd?: number;
  model?: string;
  spanIds: string[];
}

export interface TraceSessionKpi {
  turnCount: number;
  stepCount: number;
  substepCount: number;
  totalDurationMs: number;
  timingEstimated: boolean;
  totalTokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  cacheHitPct?: number;
  totalCostUsd?: number;
  model?: string;
}

export interface TraceSessionView {
  sessionId: string;
  systemSpan: TraceSpan | null;
  turns: TraceTurnView[];
  spans: TraceSpan[];
  spanById: Record<string, TraceSpan>;
  kpi: TraceSessionKpi;
  roleCounts: Record<TraceRoleFilter, number>;
  hasSubagents: boolean;
  contextInventoryAvailable: boolean;
}

export interface TraceModelInput {
  sessionId: string;
  rawMessages?: readonly SessionMessage[];
  runtimeMessages?: readonly HermesUIMessage[];
  chatMessages?: readonly ChatMessage[];
  turnStats?: readonly UiTurnStats[];
  sessionDetail?: SessionDetail | null;
  sessionUsage?: SessionUsageResult | null;
  contextInventory?: ContextInventoryResult | null;
  subagents?: readonly SubagentProgress[];
  cliDelegations?: readonly CliDelegationEntry[];
  isLiveSession?: boolean;
  runtimeIsBusy?: boolean;
  turnStartedAt?: number;
  turnFirstTokenAt?: number;
  now?: number;
}

export interface WaterfallBar {
  spanId: string;
  lane: TraceLane;
  visualLane: TraceLane;
  kind: TraceSpanKind;
  leftPct: number;
  widthPct: number;
  ttftPct: number;
  status: TraceSpanStatus;
  label: string;
  durationMs: number;
  timingEstimated: boolean;
}

export interface WaterfallGapBreak {
  /** Horizontal position (%) of the folded idle-gap divider on the track. */
  pct: number;
  /** Original idle gap duration (ms) that was folded. */
  gapMs: number;
}

export interface WaterfallLayout {
  lanes: Array<{ id: TraceLane; label: string }>;
  bars: WaterfallBar[];
  ticks: Array<{ label: string; pct: number }>;
  totalMs: number;
  /** Folded idle gaps (> 5s) compressed out of the active duration timeline. */
  breaks?: WaterfallGapBreak[];
  /** Total idle duration (ms) folded out by active-time compression. */
  foldedIdleMs?: number;
  /** Focused turn index when locally zoomed to one turn, else null. */
  focusedTurn?: number | null;
}

const SINGLE_MESSAGE_RESPONSE = z.object({
  session_id: z.string().optional(),
  profile: z.string().optional(),
  message: SessionMessage,
});

export interface FullSessionMessageResult {
  content: string;
  reasoning?: string;
  raw: SessionMessage;
}

/** On-demand fetch of one untruncated persisted message via transport.ts. */
export async function fetchSessionMessageFull(
  sessionId: string,
  messageId: number,
  profile?: string | null,
  signal?: AbortSignal,
): Promise<FullSessionMessageResult> {
  const path = withProfileQuery(
    `/api/sessions/${encodeURIComponent(sessionId)}/messages/${messageId}?inline_images=false`,
    profile,
  );
  const res = await fetchJSON(path, { signal }, SINGLE_MESSAGE_RESPONSE);
  return {
    content: res.message.content ?? "",
    reasoning: res.message.reasoning_content ?? res.message.reasoning ?? undefined,
    raw: res.message,
  };
}

// ── Shared pure helpers ──────────────────────────────────────────────────────

const DISK_PATH_RE = /(?:完整输出已落盘|full output saved to|saved to|output_path)[:：\s]+([^\s\]\n"']+)/i;
const TRUNCATION_HINT_RE = /(?:\[完整输出已落盘|output truncated|truncated to|bytes omitted|chars omitted|\.\.\.\s*\[\d+)/i;

export function compactLine(text: string | null | undefined, max = 96): string {
  if (!text) return "";
  const one = text.replace(/\s+/g, " ").trim();
  if (!one) return "";
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

export function safeJsonParse(raw: string | null | undefined): unknown {
  const s = raw?.trim();
  if (!s || !/^[{[]/.test(s)) return undefined;
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

export function asObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function finiteNum(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function findLastItem<T>(items: readonly T[], predicate: (item: T) => boolean): T | undefined {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    if (predicate(items[i]!)) return items[i];
  }
  return undefined;
}

export function normalizeEpochMs(ts: number | undefined, fallback: number): number {
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return fallback;
  return ts < 1e12 ? Math.round(ts * 1000) : Math.round(ts);
}

export function inspectToolOutput(raw: string | null | undefined): {
  output?: string;
  exitCode?: number;
  durationMs?: number;
  truncated: boolean;
  truncatedPath?: string;
  lineCount: number;
  error?: string;
} {
  const text = raw ?? "";
  const lineCount = text ? text.split("\n").length : 0;
  const parsed = safeJsonParse(text);
  const obj = asObject(parsed);
  const exitCode = finiteNum(obj?.exit_code ?? obj?.returncode ?? obj?.exitCode);
  const durationSec = finiteNum(obj?.duration_s ?? obj?.duration_seconds);
  const durationDirectMs = finiteNum(obj?.duration_ms ?? obj?.elapsed_ms);
  const durationMs =
    durationDirectMs !== undefined
      ? Math.max(0, Math.round(durationDirectMs))
      : durationSec !== undefined
        ? Math.max(0, Math.round(durationSec * 1000))
        : undefined;
  const pathFromJson =
    typeof obj?.output_path === "string"
      ? obj.output_path
      : typeof obj?.full_output_path === "string"
        ? obj.full_output_path
        : typeof obj?.truncated_file_path === "string"
          ? obj.truncated_file_path
          : undefined;
  const pathMatch = text.match(DISK_PATH_RE);
  const truncatedPath = pathFromJson ?? pathMatch?.[1];
  const truncated =
    obj?.truncated === true || Boolean(truncatedPath) || TRUNCATION_HINT_RE.test(text);
  const error =
    toolResultError(parsed) ?? (exitCode !== undefined && exitCode !== 0 ? `exit ${exitCode}` : undefined);
  return { output: text || undefined, exitCode, durationMs, truncated, truncatedPath, lineCount, error };
}

export function summarizeToolRow(name: string, args?: Record<string, unknown>, output?: string): string {
  let argSnippet = "";
  if (args) {
    try {
      argSnippet = compactLine(JSON.stringify(args), 46);
    } catch {
      argSnippet = "";
    }
  }
  const outSnippet = compactLine(output, 32);
  if (argSnippet && outSnippet) return `${name} ${argSnippet} → ${outSnippet}`;
  if (argSnippet) return `${name} ${argSnippet}`;
  if (outSnippet) return `${name} → ${outSnippet}`;
  return name;
}

export function computeCacheHitPct(
  cacheRead?: number,
  input?: number,
  cacheWrite?: number,
  directPct?: number,
): number | undefined {
  if (directPct !== undefined && Number.isFinite(directPct) && (directPct > 0 || (cacheRead ?? 0) > 0)) {
    return Math.max(0, Math.min(100, Math.round(directPct * 10) / 10));
  }
  if (!cacheRead || cacheRead <= 0) return undefined;
  const inp = input ?? 0;
  const cw = cacheWrite ?? 0;
  const denom = inp >= cacheRead ? inp : inp + cacheRead + cw;
  if (denom <= 0) return undefined;
  return Math.max(0, Math.min(100, Math.round((cacheRead / denom) * 1000) / 10));
}

export function formatTimestampMs(epochMs: number, dateOnlyTime = false): string {
  const d = new Date(epochMs);
  if (!Number.isFinite(d.getTime())) return "—";
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
  if (dateOnlyTime) return time;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time}`;
}

export function formatExactMs(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return "—";
  return `${Math.round(ms).toLocaleString("en-US")} ms`;
}
