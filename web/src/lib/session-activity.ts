import { atom } from "jotai";
import type { HermesMessagePart, HermesUIMessage, SessionSummary } from "@hermes/protocol";
import { resolvePersistentSessionId, resolveSessionIdAliases } from "@/lib/session-map";
import {
  chatRuntimeBySessionAtom,
  type ChatRuntimeBySession,
  type ChatSessionRuntime,
  type StreamStatus,
} from "@/stores/chat";

export function isRuntimeRunning(runtime: ChatSessionRuntime | undefined): boolean {
  if (!runtime) return false;
  if (runtime.pendingClarifications?.length) return true;
  if (
    runtime.streamStatus === "error" ||
    runtime.streamStatus === "complete" ||
    runtime.streamStatus === "idle"
  ) {
    return false;
  }
  return (
    runtime.streamStatus === "connecting" ||
    runtime.streamStatus === "streaming" ||
    runtime.pendingApprovals.length > 0 ||
    runtime.messages.some((message) =>
      message.parts.some((part) => part.type === "tool" && part.state === "running"),
    )
  );
}

/**
 * Default silence window (ms) after which a running turn is considered stalled.
 *
 * The connection-level heartbeat in `gateway-client.ts` only proves the
 * desktop↔gateway socket is alive — it cannot detect a turn wedged on a dead
 * model-provider call (the gateway keeps answering pings while the agent
 * thread is blocked). This task-level watchdog covers that gap. The threshold
 * is deliberately generous: legitimate pre-first-token thinking on large
 * contexts can be tens of seconds, and the backend itself surfaces a live
 * `provider_stalled` status around its own stale timeout — so this only fires
 * when the backend has gone *completely* silent.
 */
export const STALL_WATCHDOG_THRESHOLD_MS = 90_000;

/**
 * True while any tool part in the live runtime is still executing.
 *
 * A running tool is legitimate, expected work — a `terminal` tool can hold a
 * long task with the backend sending nothing the whole time. While a tool is
 * running the stall clock must be paused, otherwise the watchdog would
 * mislabel a busy tool as a wedged model-provider call and surface the
 * "模型服务已…无响应" notice mid-task.
 */
export function hasRunningTool(runtime: ChatSessionRuntime): boolean {
  return runtime.messages.some((message) =>
    message.parts.some((part) => part.type === "tool" && part.state === "running"),
  );
}

/**
 * Milliseconds since the backend last sent anything for a *running* turn, or
 * `null` when the turn is not running (so callers can stop their timer).
 *
 * Pending approvals pause the clock: the turn is legitimately waiting on the
 * user, not stalled. Awaiting-approval turns return `null`. So does a turn
 * with a tool still running (e.g. a long terminal command): the backend may
 * legitimately stay silent for the whole tool duration, so the stall
 * watchdog must not fire while a tool is busy.
 */
export function streamSilenceMs(
  runtime: ChatSessionRuntime | undefined,
  now: number = Date.now(),
): number | null {
  if (!runtime || !isRuntimeRunning(runtime)) return null;
  if (runtime.pendingApprovals.length > 0 || runtime.pendingClarifications?.length) return null;
  if (hasRunningTool(runtime)) return null;
  const last = runtime.lastActivityAt ?? runtime.turnStartedAt ?? runtime.updatedAt;
  if (typeof last !== "number" || !Number.isFinite(last)) return null;
  return Math.max(0, now - last);
}

function findRuntimeForSession(
  sessionId: string,
  runtimeBySession: ChatRuntimeBySession,
): ChatSessionRuntime | undefined {
  for (const [runtimeSessionId, runtime] of Object.entries(runtimeBySession)) {
    if (
      runtimeSessionId === sessionId ||
      resolvePersistentSessionId(runtimeSessionId) === sessionId
    ) {
      return runtime;
    }
  }
  return undefined;
}

export function isSessionRunning(
  session: SessionSummary,
  runtimeBySession: ChatRuntimeBySession = {},
): boolean {
  const runtime = findRuntimeForSession(session.id, runtimeBySession);
  if (runtime) return isRuntimeRunning(runtime);

  return session.is_active === true && session.message_count === 0;
}

function unixSecondsFromRuntimeMs(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return Math.floor(Date.now() / 1000);
  }
  // Runtime timestamps are created from Date.now() in the renderer, while the
  // REST session API reports Unix seconds. Keep small test fixtures untouched.
  return value > 100_000_000_000 ? Math.floor(value / 1000) : value;
}

function textFromPart(part: HermesMessagePart): string {
  if (part.type === "text" || part.type === "reasoning" || part.type === "progress") {
    return part.text;
  }
  if (part.type === "notice") return part.text;
  if (part.type === "image") {
    return part.alt || part.name || part.title || "";
  }
  if (part.type === "tool") return part.name;
  return "";
}

function compactText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function messageText(message: HermesUIMessage): string {
  return compactText(message.parts.map(textFromPart).filter(Boolean).join(" "));
}

function firstUserPreview(runtime: ChatSessionRuntime): string | undefined {
  const user = runtime.messages.find((message) => message.role === "user");
  const preview = user ? messageText(user) : "";
  return preview || undefined;
}

function runtimeStartedAt(runtime: ChatSessionRuntime): number {
  const firstMessageCreatedAt = runtime.messages[0]?.createdAt;
  return unixSecondsFromRuntimeMs(runtime.turnStartedAt ?? firstMessageCreatedAt ?? runtime.updatedAt);
}

function sessionMatchesRuntimeId(session: SessionSummary, runtimeSessionId: string): boolean {
  const persistentSessionId = resolvePersistentSessionId(runtimeSessionId);
  return (
    session.id === runtimeSessionId ||
    session.id === persistentSessionId ||
    resolvePersistentSessionId(session.id) === persistentSessionId
  );
}

export function sessionIdMatches(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  return resolveSessionIdAliases(a, { includeExpired: true }).includes(b);
}

function liveRuntimeSessionSummary(
  sessionId: string,
  runtime: ChatSessionRuntime,
): SessionSummary | null {
  if (!isRuntimeRunning(runtime)) return null;
  const persistentSessionId = resolvePersistentSessionId(sessionId) ?? sessionId;
  const preview = firstUserPreview(runtime);
  const model = runtime.messages.find((message) => message.metadata?.model)?.metadata?.model ?? "";

  return {
    id: persistentSessionId,
    source: "gateway",
    user_id: null,
    model,
    title: null,
    preview,
    started_at: runtimeStartedAt(runtime),
    ended_at: null,
    end_reason: null,
    message_count: runtime.messages.length,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
    is_active: true,
  };
}

export function mergeLiveRuntimeSessions(
  sessions: readonly SessionSummary[],
  runtimeBySession: ChatRuntimeBySession = {},
): SessionSummary[] {
  const merged = [...sessions];
  const synthetic: SessionSummary[] = [];

  for (const [runtimeSessionId, runtime] of Object.entries(runtimeBySession)) {
    if (merged.some((session) => sessionMatchesRuntimeId(session, runtimeSessionId))) {
      continue;
    }
    const summary = liveRuntimeSessionSummary(runtimeSessionId, runtime);
    if (summary) synthetic.push(summary);
  }

  synthetic.sort((a, b) => b.started_at - a.started_at);
  return [...synthetic, ...merged];
}

export interface ChatSessionSummary {
  running: boolean;
  streamStatus: StreamStatus;
  pendingApprovalCount: number;
  startedAt: number;
  model: string;
  preview?: string;
  messageCount: number;
}

export type ChatSessionSummaryMap = Record<string, ChatSessionSummary>;

function buildChatSessionSummary(runtime: ChatSessionRuntime): ChatSessionSummary {
  const running = isRuntimeRunning(runtime);
  return {
    running,
    streamStatus: runtime.streamStatus,
    pendingApprovalCount: runtime.pendingApprovals.length,
    startedAt: running ? runtimeStartedAt(runtime) : 0,
    model: running
      ? runtime.messages.find((message) => message.metadata?.model)?.metadata?.model ?? ""
      : "",
    preview: running ? firstUserPreview(runtime) : undefined,
    messageCount: running ? runtime.messages.length : 0,
  };
}

function sameChatSessionSummary(a: ChatSessionSummary | undefined, b: ChatSessionSummary): boolean {
  return Boolean(
    a &&
      a.running === b.running &&
      a.streamStatus === b.streamStatus &&
      a.pendingApprovalCount === b.pendingApprovalCount &&
      a.startedAt === b.startedAt &&
      a.model === b.model &&
      a.preview === b.preview &&
      a.messageCount === b.messageCount,
  );
}

/**
 * Lightweight, referentially-stable summary of live session status.
 *
 * Returns the exact previous map reference whenever streaming text/reasoning
 * deltas do not change discrete session state (running / pending approvals /
 * message count), shielding Sidebar, Panel, History, and TaskCard from 60 FPS
 * re-renders while an assistant reply streams.
 */
const prevSummaryMapByStore = new WeakMap<ChatRuntimeBySession, ChatSessionSummaryMap>();
let lastSummaryMap: ChatSessionSummaryMap = {};

export const chatSessionSummaryMapAtom = atom<ChatSessionSummaryMap>((get) => {
  const runtimeBySession = get(chatRuntimeBySessionAtom);
  const cached = prevSummaryMapByStore.get(runtimeBySession);
  if (cached) return cached;

  const entries = Object.entries(runtimeBySession);
  const prevKeys = Object.keys(lastSummaryMap);
  let changed = entries.length !== prevKeys.length;
  const next: ChatSessionSummaryMap = {};

  for (const [sessionId, runtime] of entries) {
    const candidate = buildChatSessionSummary(runtime);
    const prev = lastSummaryMap[sessionId];
    if (sameChatSessionSummary(prev, candidate)) {
      next[sessionId] = prev!;
    } else {
      changed = true;
      next[sessionId] = candidate;
    }
  }

  const result = changed ? next : lastSummaryMap;
  if (changed) lastSummaryMap = result;
  prevSummaryMapByStore.set(runtimeBySession, result);
  return result;
});

function findSummaryForSession(
  sessionId: string,
  summaryBySession: ChatSessionSummaryMap,
): ChatSessionSummary | undefined {
  const direct = summaryBySession[sessionId];
  if (direct) return direct;
  for (const [runtimeSessionId, summary] of Object.entries(summaryBySession)) {
    if (resolvePersistentSessionId(runtimeSessionId) === sessionId) {
      return summary;
    }
  }
  return undefined;
}

export function isSessionRunningFromSummary(
  session: SessionSummary,
  summaryBySession: ChatSessionSummaryMap = {},
): boolean {
  const summary = findSummaryForSession(session.id, summaryBySession);
  if (summary) return summary.running;
  return session.is_active === true && session.message_count === 0;
}

export function mergeLiveRuntimeSummaries(
  sessions: readonly SessionSummary[],
  summaryBySession: ChatSessionSummaryMap = {},
): SessionSummary[] {
  const merged = [...sessions];
  const synthetic: SessionSummary[] = [];

  for (const [runtimeSessionId, summary] of Object.entries(summaryBySession)) {
    if (!summary.running) continue;
    if (merged.some((session) => sessionMatchesRuntimeId(session, runtimeSessionId))) {
      continue;
    }
    const persistentSessionId = resolvePersistentSessionId(runtimeSessionId) ?? runtimeSessionId;
    synthetic.push({
      id: persistentSessionId,
      source: "gateway",
      user_id: null,
      model: summary.model,
      title: null,
      preview: summary.preview,
      started_at: summary.startedAt,
      ended_at: null,
      end_reason: null,
      message_count: summary.messageCount,
      input_tokens: 0,
      output_tokens: 0,
      estimated_cost_usd: null,
      is_active: true,
    });
  }

  synthetic.sort((a, b) => b.started_at - a.started_at);
  return [...synthetic, ...merged];
}
