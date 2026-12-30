import { atom } from "jotai";
import type { GatewayEvent, SubagentListResult } from "@hermes/protocol";
import { explicitProfile } from "@/lib/session-profile";
import { toolResultError } from "@/lib/tool-result";
import { getSessionRuntimeAtom } from "./chat";
import { mergeSubagentListSnapshot } from "./subagent-hydration";
import { activeProfileAtom } from "./ui";

export { mergeSubagentListSnapshot } from "./subagent-hydration";

// 子代理（subagent）监视状态。后端（Hermes-CN-Core tui_gateway/server.py 的
// _on_tool_progress）通过 /api/ws 下发 subagent.* 事件，payload 字段已与后端核对：
//   goal, task_count, task_index, subagent_id, parent_id, depth, model,
//   tool_count, toolsets, input_tokens, output_tokens, reasoning_tokens,
//   api_calls, cost_usd, files_read, files_written,
//   output_tail[{tool, preview, is_error}], tool_name, text, status,
//   summary, duration_seconds
// 逻辑移植自官方桌面端 apps/desktop/src/store/subagents.ts（nanostores → Jotai），
// 纯函数化以便单测。详见 issue #238。

export type SubagentStatus = "completed" | "failed" | "interrupted" | "queued" | "running";
export type SubagentStreamKind = "progress" | "summary" | "thinking" | "tool";

export interface SubagentStreamEntry {
  at: number;
  isError?: boolean;
  kind: SubagentStreamKind;
  text: string;
}

export interface SubagentProgress {
  id: string;
  /** Normalized owning profile (mirrors CliDelegationEntry.profile for cross-profile isolation). */
  profile?: string;
  parentId: string | null;
  goal: string;
  model?: string;
  status: SubagentStatus;
  taskCount: number;
  taskIndex: number;
  /** False when taskIndex was defaulted from a SubagentSnapshot lacking wire task_index. */
  taskIndexAuthoritative?: boolean;
  startedAt: number;
  updatedAt: number;
  durationSeconds?: number;
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
  toolCount?: number;
  filesRead: string[];
  filesWritten: string[];
  stream: SubagentStreamEntry[];
  summary?: string;
  /** Active tool while running — cleared on terminal status. */
  currentTool?: string;
  /** Child's durable stored session ID (used for session.transcript). */
  childSessionId?: string;
  /** Whether Core currently accepts steer messages for this child. */
  acceptingSteer?: boolean;
  /** Last started tool name reported by subagent.list snapshots. */
  lastTool?: string;
  /** Async delegation identifier linking snapshots and durable failed rows. */
  delegationId?: string;
}

export interface SubagentNode extends SubagentProgress {
  children: SubagentNode[];
}

export type SubagentPayload = Record<string, unknown>;

const TERMINAL: ReadonlySet<SubagentStatus> = new Set(["completed", "failed", "interrupted"]);
const MAX_STREAM = 24;
const PREVIEW_MAX = 220;
const SUMMARY_PREVIEW_MAX = 600;
const TOOL_PREVIEW_MAX = 96;

export const SUBAGENT_EVENT_TYPES: ReadonlySet<string> = new Set([
  "subagent.spawn_requested",
  "subagent.start",
  "subagent.thinking",
  "subagent.tool",
  "subagent.progress",
  "subagent.complete",
]);

const isStr = (v: unknown): v is string => typeof v === "string";
const str = (v: unknown) => (isStr(v) ? v : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const strList = (v: unknown) => (Array.isArray(v) ? v.filter(isStr) : []);

const asStatus = (v: unknown): SubagentStatus => {
  if (v === "completed" || v === "failed" || v === "interrupted" || v === "queued") return v;
  if (v === "error" || v === "timeout") return "failed";
  return "running";
};

const compact = (text: string, max = PREVIEW_MAX) => {
  const line = text.replace(/\s+/g, " ").trim();
  if (!line) return "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

// Preserve line breaks and indentation for terminal summaries so Markdown blocks
// (especially fenced code/JSON blocks, lists, and headings) remain valid.
const compactSummary = (text: string, max = SUMMARY_PREVIEW_MAX) => {
  const normalized = text
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!normalized) return "";
  const chars = Array.from(normalized);
  if (chars.length <= max) return normalized;
  return `${chars.slice(0, Math.max(1, max - 1)).join("").trimEnd()}…`;
};

const toolLabel = (name: string) =>
  name
    .split("_")
    .filter(Boolean)
    .map((p) => p[0]!.toUpperCase() + p.slice(1))
    .join(" ") || name;

const formatTool = (name: string, preview = "") => {
  const snippet = compact(preview, TOOL_PREVIEW_MAX);
  return snippet ? `${toolLabel(name)}("${snippet}")` : toolLabel(name);
};

interface TailEntry {
  isError?: boolean;
  preview?: string;
  tool?: string;
}

const asTail = (v: unknown): TailEntry[] =>
  Array.isArray(v)
    ? v
        .filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
        .map((item) => ({
          isError: item.is_error === true,
          preview: str(item.preview) || undefined,
          tool: str(item.tool) || undefined,
        }))
    : [];

export const idOf = (p: SubagentPayload) =>
  str(p.subagent_id) || `${str(p.parent_id) || "root"}:${num(p.task_index) ?? 0}:${str(p.goal)}`;

const appendStream = (stream: SubagentStreamEntry[], entry: SubagentStreamEntry) => {
  const last = stream.at(-1);
  if (last?.kind === entry.kind && last.text === entry.text && last.isError === entry.isError) {
    return stream;
  }
  return [...stream, entry].slice(-MAX_STREAM);
};

function streamFromPayload(
  payload: SubagentPayload,
  status: SubagentStatus,
  eventType: string,
  at: number,
): SubagentStreamEntry[] {
  const out: SubagentStreamEntry[] = [];
  const tool = str(payload.tool_name);
  const preview = str(payload.tool_preview) || str(payload.text);
  const text = compact(str(payload.text) || preview);

  for (const tail of asTail(payload.output_tail)) {
    const line = tail.tool ? formatTool(tail.tool, tail.preview ?? "") : compact(tail.preview ?? "");
    if (line) {
      out.push({ at, isError: tail.isError, kind: tail.tool ? "tool" : "progress", text: line });
    }
  }

  if (tool) {
    out.push({ at, isError: !!payload.error, kind: "tool", text: formatTool(tool, preview) });
  }

  if (eventType === "subagent.progress" && text) {
    out.push({ at, isError: !!payload.error, kind: "progress", text });
  }

  if (eventType === "subagent.thinking" && text) {
    out.push({ at, kind: "thinking", text });
  }

  const summary = compactSummary(str(payload.summary) || str(payload.text));
  if (TERMINAL.has(status) && summary) {
    out.push({ at, isError: status === "failed", kind: "summary", text: summary });
  }

  return out;
}

function toProgress(
  payload: SubagentPayload,
  prev: SubagentProgress | undefined,
  eventType: string,
  now: number,
): SubagentProgress {
  const status = asStatus(payload.status);
  const tool = str(payload.tool_name);
  const stream = streamFromPayload(payload, status, eventType, now).reduce(appendStream, prev?.stream ?? []);
  const filesRead = strList(payload.files_read);
  const filesWritten = strList(payload.files_written);

  return {
    id: prev?.id ?? idOf(payload),
    profile: prev?.profile,
    parentId: str(payload.parent_id) || prev?.parentId || null,
    goal: str(payload.goal) || prev?.goal || "Subagent",
    model: str(payload.model) || prev?.model,
    status,
    taskCount: num(payload.task_count) ?? prev?.taskCount ?? 1,
    taskIndex: num(payload.task_index) ?? prev?.taskIndex ?? 0,
    taskIndexAuthoritative:
      num(payload.task_index) !== undefined ? true : prev?.taskIndexAuthoritative,
    startedAt: prev?.startedAt ?? now,
    updatedAt: now,
    durationSeconds: num(payload.duration_seconds) ?? prev?.durationSeconds,
    costUsd: num(payload.cost_usd) ?? prev?.costUsd,
    inputTokens: num(payload.input_tokens) ?? prev?.inputTokens,
    outputTokens: num(payload.output_tokens) ?? prev?.outputTokens,
    toolCount: num(payload.tool_count) ?? prev?.toolCount,
    filesRead: filesRead.length ? filesRead : (prev?.filesRead ?? []),
    filesWritten: filesWritten.length ? filesWritten : (prev?.filesWritten ?? []),
    stream,
    summary: str(payload.summary) || prev?.summary,
    currentTool: TERMINAL.has(status) ? undefined : tool || prev?.currentTool,
    childSessionId: str(payload.child_session_id) || prev?.childSessionId,
    acceptingSteer:
      typeof payload.accepting_steer === "boolean" ? payload.accepting_steer : prev?.acceptingSteer,
    lastTool: str(payload.last_tool) || tool || prev?.lastTool,
    delegationId: str(payload.delegation_id) || prev?.delegationId,
  };
}

// 跨回合保留的行数上限：debug 场景下已结束的子代理留在面板里，防无限累积。
const MAX_ITEMS = 40;

/** Pure upsert: returns a new list (or the same ref if nothing changed). Terminal
 *  subagents are frozen — late events for a completed/failed branch are ignored. */
export function reduceSubagentList(
  list: readonly SubagentProgress[],
  payload: SubagentPayload,
  createIfMissing: boolean,
  eventType: string,
  now: number,
): SubagentProgress[] {
  const arr = list as SubagentProgress[];
  const id = idOf(payload);
  const idx = arr.findIndex((item) => item.id === id);
  if (idx < 0 && !createIfMissing) return arr;
  const prev = idx >= 0 ? arr[idx] : undefined;
  if (prev && TERMINAL.has(prev.status)) return arr;
  const next = toProgress(payload, prev, eventType, now);
  if (idx >= 0) return arr.map((item) => (item.id === id ? next : item));
  const appended = [...arr, next];
  return appended.length > MAX_ITEMS ? appended.slice(-MAX_ITEMS) : appended;
}

/** 新回合开始：上一轮仍未收尾的行标记为 interrupted（事件流没走完），
 *  已终态的行原样保留。返回同引用表示无变化。 */
export function markUnfinishedInterrupted(list: readonly SubagentProgress[]): SubagentProgress[] {
  if (!list.some((item) => !TERMINAL.has(item.status))) return list as SubagentProgress[];
  return list.map((item) =>
    TERMINAL.has(item.status) ? item : { ...item, status: "interrupted" as const },
  );
}

/** True for client-synthesized rows without a live Core subagent_id (cannot steer/stop/continue). */
export function isSyntheticSubagentId(id: string): boolean {
  return id.startsWith("delegate-tool:") || id.startsWith("delegation:");
}

/** Scope a session's subagent entries to a single normalized profile. */
export function subagentsForProfile(
  list: readonly SubagentProgress[],
  profile?: string | null,
): SubagentProgress[] {
  const target = explicitProfile(profile);
  return list.filter((entry) => explicitProfile(entry.profile) === target);
}

/** 面板「清空已结束」：只留仍在运行/排队的行（提供 profile 时仅清理该档案下的条目）。 */
export function dropFinishedSubagents(
  list: readonly SubagentProgress[],
  profile?: string | null,
): SubagentProgress[] {
  const target = profile !== undefined ? explicitProfile(profile) : undefined;
  const next = list.filter(
    (item) =>
      !TERMINAL.has(item.status) ||
      (target !== undefined && explicitProfile(item.profile) !== target),
  );
  return next.length === list.length ? (list as SubagentProgress[]) : next;
}

/** Drop synthetic delegate-tool fallback rows (used once native subagent.* events
 *  start arriving for a session, so the two paths don't double-count). */
export function pruneDelegateFallback(list: readonly SubagentProgress[]): SubagentProgress[] {
  const next = list.filter((item) => !item.id.startsWith("delegate-tool:"));
  return next.length === list.length ? (list as SubagentProgress[]) : next;
}

const firstString = (...candidates: unknown[]): string => {
  for (const v of candidates) {
    if (typeof v === "string" && v) return v;
  }
  return "";
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function parseMaybeRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      return asRecord(JSON.parse(value));
    } catch {
      return {};
    }
  }
  return asRecord(value);
}

/** Synthesize subagent rows from a `delegate_task` tool event when the backend
 *  isn't emitting native subagent.* events. Ported from upstream
 *  use-message-stream.ts `delegateTaskPayloads`. */
export function delegateTaskPayloads(
  payload: SubagentPayload | undefined,
  phase: "running" | "complete",
  sourceEventType?: string,
): SubagentPayload[] {
  if (!payload || payload.name !== "delegate_task") return [];

  const args = parseMaybeRecord(payload.args ?? payload.input);
  const result = parseMaybeRecord(payload.result);
  const rawTasks = Array.isArray(args.tasks) ? args.tasks : [];
  const tasks = rawTasks.length ? rawTasks.map(parseMaybeRecord) : [args];
  const resultError = toolResultError(payload.result);
  const isFailed = Boolean(payload.error) || payload.is_error === true || Boolean(resultError);
  const status: SubagentStatus = phase === "complete" ? (isFailed ? "failed" : "completed") : "running";
  const toolId = payload.tool_id || payload.tool_call_id || payload.id || "delegate_task";
  const progressText = firstString(payload.preview, payload.message, payload.context);

  const eventType =
    phase === "complete"
      ? "subagent.complete"
      : sourceEventType === "tool.start"
        ? "subagent.start"
        : "subagent.progress";

  return tasks.map((task, index) => {
    const goal = firstString(task.goal, args.goal, payload.context) || "子任务";
    const summary = firstString(result.summary, resultError, payload.error, payload.summary, payload.message);
    return {
      depth: 0,
      duration_seconds: payload.duration_s,
      goal,
      status,
      subagent_id: `delegate-tool:${String(toolId)}:${index}`,
      summary: summary || undefined,
      task_count: tasks.length,
      task_index: index,
      text: eventType === "subagent.progress" ? progressText || goal : undefined,
      tool_name: eventType === "subagent.start" ? "delegate_task" : undefined,
      tool_preview: eventType === "subagent.start" ? progressText : undefined,
      toolsets: Array.isArray(task.toolsets) ? task.toolsets : Array.isArray(args.toolsets) ? args.toolsets : [],
      output_tail:
        phase === "complete" && summary
          ? [{ is_error: isFailed, preview: summary, tool: "delegate_task" }]
          : undefined,
    } satisfies SubagentPayload;
  });
}

export function buildSubagentTree(items: readonly SubagentProgress[]): SubagentNode[] {
  const nodes = new Map<string, SubagentNode>();
  for (const item of items) {
    nodes.set(item.id, { ...item, children: [] });
  }

  const roots: SubagentNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.parentId ? nodes.get(node.parentId) : null;
    if (parent) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
  }

  const sort = (a: SubagentNode, b: SubagentNode) =>
    a.startedAt - b.startedAt || a.taskIndex - b.taskIndex || a.goal.localeCompare(b.goal);
  const walk = (node: SubagentNode) => node.children.sort(sort).forEach(walk);
  roots.sort(sort).forEach(walk);
  return roots;
}

export const flattenSubagents = (nodes: readonly SubagentNode[]): SubagentNode[] =>
  nodes.flatMap((node) => [node, ...flattenSubagents(node.children)]);

export const activeSubagentCount = (items: readonly SubagentProgress[]) =>
  items.filter((item) => item.status === "queued" || item.status === "running").length;

/** Default number of latest completed subagents shown directly when no active/failed items exist. */
export const COMPLETED_SUBAGENT_VISIBLE_LIMIT = 3;

function nodeSeverityRank(node: SubagentNode): number {
  let rank =
    node.status === "failed" || node.status === "interrupted"
      ? 0
      : node.status === "queued"
        ? 1
        : node.status === "running"
          ? 2
          : 3;
  for (const child of node.children) {
    rank = Math.min(rank, nodeSeverityRank(child));
  }
  return rank;
}

export function isSubagentNodeCompleted(node: SubagentNode): boolean {
  return node.status === "completed" && node.children.every(isSubagentNodeCompleted);
}

/**
 * Triage root subagents for display:
 * - Active / failed / queued items rise to top sorted by severity (`failed > waiting > running`)
 * - Completed items sort newest-first for clean folding / recent-3 slicing
 */
export function triageSubagentRoots(roots: readonly SubagentNode[]): {
  attention: SubagentNode[];
  completed: SubagentNode[];
  ordered: SubagentNode[];
} {
  const attention: SubagentNode[] = [];
  const completed: SubagentNode[] = [];
  for (const node of roots) {
    if (isSubagentNodeCompleted(node)) completed.push(node);
    else attention.push(node);
  }
  attention.sort(
    (a, b) =>
      nodeSeverityRank(a) - nodeSeverityRank(b) ||
      a.startedAt - b.startedAt ||
      a.taskIndex - b.taskIndex,
  );
  completed.sort(
    (a, b) =>
      b.updatedAt - a.updatedAt ||
      b.startedAt - a.startedAt ||
      b.taskIndex - a.taskIndex,
  );
  return { attention, completed, ordered: [...attention, ...completed] };
}

/** Highest-severity aggregate status tone across subagents (`failed > waiting > running > idle`). */
export type SubagentAggregateTone = "failed" | "waiting" | "running" | "idle";

export function computeSubagentAggregateTone(
  items: readonly Pick<SubagentProgress, "status">[],
  cliStatuses?: readonly string[],
): SubagentAggregateTone {
  let hasWaiting = false;
  let hasRunning = false;

  for (const item of items) {
    if (item.status === "failed") return "failed";
    if (item.status === "queued") hasWaiting = true;
    else if (item.status === "running") hasRunning = true;
  }

  if (cliStatuses) {
    for (const status of cliStatuses) {
      if (status === "failed" || status === "lost") return "failed";
      if (status === "running") hasRunning = true;
    }
  }

  if (hasWaiting) return "waiting";
  if (hasRunning) return "running";
  return "idle";
}

// ── Jotai state + gateway routing ───────────────────────────────────────────

export const subagentsBySessionAtom = atom<Record<string, SubagentProgress[]>>({});

/** Derived Jotai selector mapping each session id to its highest-severity aggregate tone (`failed > waiting > running > idle`). */
export const subagentAggregateToneBySessionAtom = atom<Record<string, SubagentAggregateTone>>(
  (get) => {
    const bySession = get(subagentsBySessionAtom);
    const out: Record<string, SubagentAggregateTone> = {};
    for (const [sid, list] of Object.entries(bySession)) {
      out[sid] = computeSubagentAggregateTone(list);
    }
    return out;
  },
);

/** Derived Jotai selector computing the workspace-wide highest-severity subagent tone (`failed > waiting > running > idle`). */
export const subagentAggregateToneAtom = atom<SubagentAggregateTone>((get) => {
  const bySession = get(subagentsBySessionAtom);
  let hasWaiting = false;
  let hasRunning = false;
  for (const list of Object.values(bySession)) {
    const tone = computeSubagentAggregateTone(list);
    if (tone === "failed") return "failed";
    if (tone === "waiting") hasWaiting = true;
    else if (tone === "running") hasRunning = true;
  }
  if (hasWaiting) return "waiting";
  if (hasRunning) return "running";
  return "idle";
});

/** Create a derived Jotai selector resolving the highest-severity tone across candidate session IDs. */
export function createSessionSubagentToneAtom(candidates: readonly (string | undefined)[]) {
  return atom<SubagentAggregateTone>((get) => {
    const bySession = get(subagentsBySessionAtom);
    for (const id of candidates) {
      if (id && bySession[id]?.length) {
        return computeSubagentAggregateTone(bySession[id]!);
      }
    }
    return "idle";
  });
}

// Renderer-global singleton: (profile, session_id) pairs that have emitted native subagent.* events.
// Once a scoped session goes native we prune synthetic delegate-tool fallback rows and
// stop synthesizing them, so the two ingestion paths never double-count.
const nativeSubagentSessions = new Set<string>();

function nativeSessionKey(profile: string, sid: string): string {
  return `${profile}\0${sid}`;
}

/** Test-only: reset the native-session tracking between cases. */
export function __resetNativeSubagentSessions() {
  nativeSubagentSessions.clear();
}

function stampSubagentProfile(
  items: readonly SubagentProgress[],
  profile: string,
): SubagentProgress[] {
  return items.map((entry) => (entry.profile === profile ? entry : { ...entry, profile }));
}

/** Route a gateway event into the subagent store. Called from chat.ts's
 *  applyGatewayEventAtom (the single event funnel). Handles native subagent.*
 *  events, the delegate_task tool fallback, and per-turn clearing. */
export const routeSubagentGatewayEventAtom = atom(
  null,
  (get, set, event: GatewayEvent, now: number = Date.now()) => {
    const sid = event.session_id;
    if (!sid) return;
    const type = event.type;
    const payload = (
      event.payload && typeof event.payload === "object" ? event.payload : {}
    ) as SubagentPayload;

    // v0.21 子任务在后台运行，父会话开始新回合不代表子任务中断。
    // 保留其真实生命周期，已结束的行仍可手动清空。
    if (type === "message.start") {
      return;
    }

    const profile = explicitProfile(
      str(event.profile).trim() ||
        get(getSessionRuntimeAtom(sid)).ownerProfile ||
        get(activeProfileAtom),
    );
    const nativeKey = nativeSessionKey(profile, sid);

    if (SUBAGENT_EVENT_TYPES.has(type)) {
      const firstNative = !nativeSubagentSessions.has(nativeKey);
      nativeSubagentSessions.add(nativeKey);
      const createIfMissing = type === "subagent.spawn_requested" || type === "subagent.start";
      set(subagentsBySessionAtom, (state) => {
        const list = state[sid] ?? [];
        const prev = subagentsForProfile(list, profile);
        const base = firstNative ? pruneDelegateFallback(prev) : prev;
        const next = reduceSubagentList(base, payload, createIfMissing, type, now);
        if (next === prev) return state;
        const others = list.filter((entry) => explicitProfile(entry.profile) !== profile);
        return { ...state, [sid]: [...others, ...stampSubagentProfile(next, profile)] };
      });
      return;
    }

    // Fallback: synthesize rows from the delegate_task tool lifecycle when the
    // backend isn't emitting native subagent.* events for this session.
    if (
      (type === "tool.start" || type === "tool.generating" || type === "tool.complete") &&
      payload.name === "delegate_task" &&
      !nativeSubagentSessions.has(nativeKey)
    ) {
      const phase: "running" | "complete" = type === "tool.complete" ? "complete" : "running";
      const synth = delegateTaskPayloads(payload, phase, type);
      if (!synth.length) return;
      const eventType = phase === "complete" ? "delegate.complete" : "delegate.running";
      set(subagentsBySessionAtom, (state) => {
        const list = state[sid] ?? [];
        const prev = subagentsForProfile(list, profile);
        let next = prev;
        for (const p of synth) {
          next = reduceSubagentList(next, p, true, eventType, now);
        }
        if (next === prev) return state;
        const others = list.filter((entry) => explicitProfile(entry.profile) !== profile);
        return { ...state, [sid]: [...others, ...stampSubagentProfile(next, profile)] };
      });
    }
  },
);

/** Hydrate `subagent.list` snapshot (live children + durable failed delegations) for a profile-scoped session. */
export const hydrateSubagentsAtom = atom(
  null,
  (
    get,
    set,
    params: {
      sessionId: string;
      ownerProfile?: string | null;
      snapshot: SubagentListResult;
      now?: number;
    },
  ) => {
    const sid = params.sessionId.trim();
    if (!sid) return;
    const profile = explicitProfile(
      params.ownerProfile?.trim() ||
        get(getSessionRuntimeAtom(sid)).ownerProfile ||
        get(activeProfileAtom),
    );
    if ((params.snapshot.subagents?.length ?? 0) > 0) {
      nativeSubagentSessions.add(nativeSessionKey(profile, sid));
    }
    set(subagentsBySessionAtom, (state) => {
      const list = state[sid] ?? [];
      const prev = subagentsForProfile(list, profile);
      const next = mergeSubagentListSnapshot(prev, params.snapshot, params.now);
      if (next === prev) return state;
      const others = list.filter((entry) => explicitProfile(entry.profile) !== profile);
      return { ...state, [sid]: [...others, ...stampSubagentProfile(next, profile)] };
    });
  },
);

/** 面板「清空已结束」动作：对给到的候选会话 id 逐个清掉终态行（按档案隔离）。 */
export const clearFinishedSubagentsAtom = atom(
  null,
  (_get, set, sessionIds: (string | undefined)[], profile?: string | null) => {
    set(subagentsBySessionAtom, (state) => {
      let next = state;
      let changed = false;
      for (const sid of sessionIds) {
        if (!sid) continue;
        const prevList = next[sid];
        if (!prevList?.length) continue;
        const filtered = dropFinishedSubagents(prevList, profile);
        if (filtered !== prevList) {
          if (!changed) {
            next = { ...next };
            changed = true;
          }
          next[sid] = filtered;
        }
      }
      return next;
    });
  },
);
