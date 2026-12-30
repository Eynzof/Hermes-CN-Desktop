import type { SubagentListResult } from "@hermes/protocol";
import type { SubagentProgress, SubagentStatus, SubagentStreamEntry } from "./subagents";

const TERMINAL: ReadonlySet<SubagentStatus> = new Set(["completed", "failed", "interrupted"]);
const MAX_STREAM = 24;
const MAX_ITEMS = 40;
const SUMMARY_PREVIEW_MAX = 600;

const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

function normalizeWireStatus(v: unknown): SubagentStatus {
  if (v === "completed" || v === "failed" || v === "interrupted" || v === "queued") return v;
  if (v === "error" || v === "timeout") return "failed";
  return "running";
}

function normalizeWireTimestamp(value: number | null | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return fallback;
  return value < 1_000_000_000_000 ? Math.round(value * 1000) : Math.round(value);
}

function compactSummary(text: string, max = SUMMARY_PREVIEW_MAX): string {
  const normalized = text
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!normalized) return "";
  const chars = Array.from(normalized);
  if (chars.length <= max) return normalized;
  return `${chars.slice(0, Math.max(1, max - 1)).join("").trimEnd()}…`;
}

function appendStream(
  stream: SubagentStreamEntry[],
  entry: SubagentStreamEntry,
): SubagentStreamEntry[] {
  const last = stream.at(-1);
  if (last?.kind === entry.kind && last.text === entry.text && last.isError === entry.isError) {
    return stream;
  }
  return [...stream, entry].slice(-MAX_STREAM);
}

function sameHydratedSubagent(a: SubagentProgress, b: SubagentProgress): boolean {
  return (
    a.id === b.id &&
    a.parentId === b.parentId &&
    a.goal === b.goal &&
    a.model === b.model &&
    a.status === b.status &&
    a.toolCount === b.toolCount &&
    a.currentTool === b.currentTool &&
    a.childSessionId === b.childSessionId &&
    a.acceptingSteer === b.acceptingSteer &&
    a.lastTool === b.lastTool &&
    a.delegationId === b.delegationId &&
    a.summary === b.summary &&
    a.stream === b.stream
  );
}

/**
 * Pure merge reducer for `subagent.list` snapshots (`subagents` + durable failed `delegations`).
 * Preserves richer in-flight live `stream`, files, token metrics, and terminal freeze invariants
 * while hydrating children missing after reload/reconnect and preserving `childSessionId`,
 * `acceptingSteer`, `lastTool`, and `delegationId`.
 */
export function mergeSubagentListSnapshot(
  prevList: readonly SubagentProgress[],
  snapshot: SubagentListResult,
  now: number = Date.now(),
): SubagentProgress[] {
  const snapshots = snapshot.subagents ?? [];
  const delegations = snapshot.delegations ?? [];
  if (snapshots.length === 0 && delegations.length === 0) {
    return prevList as SubagentProgress[];
  }

  let changed = false;
  const base =
    snapshots.length > 0
      ? prevList.filter((item) => !item.id.startsWith("delegate-tool:"))
      : [...prevList];
  if (base.length !== prevList.length) changed = true;

  const next = [...base];
  const indexById = new Map<string, number>();
  next.forEach((item, idx) => indexById.set(item.id, idx));

  for (const snap of snapshots) {
    const id = snap.subagent_id?.trim();
    if (!id) continue;
    const snapStatus = normalizeWireStatus(snap.status);
    const snapStartedAt = normalizeWireTimestamp(snap.started_at, now);
    const snapToolCount = num(snap.tool_count);
    const snapLastTool = str(snap.last_tool) || undefined;
    const snapChildSessionId = str(snap.child_session_id) || undefined;
    const snapDelegationId = str(snap.delegation_id) || undefined;
    const snapAcceptingSteer =
      typeof snap.accepting_steer === "boolean" ? snap.accepting_steer : undefined;

    const existingIdx = indexById.get(id);
    if (existingIdx !== undefined) {
      const prev = next[existingIdx]!;
      const prevTerminal = TERMINAL.has(prev.status);
      const snapTerminal = TERMINAL.has(snapStatus);
      const effectiveStatus =
        prevTerminal && !snapTerminal && snapStartedAt <= prev.updatedAt
          ? prev.status
          : snapStatus;
      const effectiveTerminal = TERMINAL.has(effectiveStatus);
      const mergedToolCount =
        prev.toolCount !== undefined || snapToolCount !== undefined
          ? Math.max(prev.toolCount ?? 0, snapToolCount ?? 0)
          : undefined;
      const candidate: SubagentProgress = {
        ...prev,
        parentId: str(snap.parent_id) || prev.parentId,
        goal: str(snap.goal) || prev.goal,
        model: str(snap.model) || prev.model,
        status: effectiveStatus,
        toolCount: mergedToolCount,
        currentTool: effectiveTerminal ? undefined : prev.currentTool || snapLastTool,
        childSessionId: snapChildSessionId || prev.childSessionId,
        acceptingSteer: snapAcceptingSteer ?? prev.acceptingSteer,
        lastTool: snapLastTool || prev.lastTool,
        delegationId: snapDelegationId || prev.delegationId,
      };
      if (!sameHydratedSubagent(prev, candidate)) {
        next[existingIdx] = { ...candidate, updatedAt: now };
        changed = true;
      }
      continue;
    }

    const created: SubagentProgress = {
      id,
      parentId: str(snap.parent_id) || null,
      goal: str(snap.goal) || "Subagent",
      model: str(snap.model) || undefined,
      status: snapStatus,
      taskCount: 1,
      taskIndex: 0,
      taskIndexAuthoritative: false,
      startedAt: snapStartedAt,
      updatedAt: now,
      toolCount: snapToolCount,
      filesRead: [],
      filesWritten: [],
      stream: [],
      currentTool: TERMINAL.has(snapStatus) ? undefined : snapLastTool,
      childSessionId: snapChildSessionId,
      acceptingSteer: snapAcceptingSteer,
      lastTool: snapLastTool,
      delegationId: snapDelegationId,
    };
    indexById.set(id, next.length);
    next.push(created);
    changed = true;
  }

  for (const delegation of delegations) {
    const delegationId = delegation.delegation_id?.trim();
    if (!delegationId) continue;
    const taskIndex = num(delegation.task_index) ?? 0;
    const rowId = `delegation:${delegationId}:${taskIndex}`;
    const errorText = str(delegation.error).trim();
    const delegationGoal = str(delegation.goal).trim();
    // Never match a durable failed delegation onto a non-terminal (running/queued) sibling
    // or a completed sibling. Match only by synthetic rowId, or against an already-failed
    // row with matching delegationId and either authoritative taskIndex or exact goal match.
    const directIdx = indexById.get(rowId);
    const matchedIdx =
      directIdx !== undefined
        ? directIdx
        : next.findIndex((item) => {
            if (item.status !== "failed" || item.delegationId !== delegationId) return false;
            if (item.taskIndexAuthoritative !== false) return item.taskIndex === taskIndex;
            return Boolean(delegationGoal) && item.goal.trim() === delegationGoal;
          });
    if (matchedIdx >= 0) {
      const prev = next[matchedIdx]!;
      if (!prev.summary && errorText) {
        const summaryText = compactSummary(errorText);
        next[matchedIdx] = {
          ...prev,
          summary: errorText,
          stream: summaryText
            ? appendStream(prev.stream, { at: now, isError: true, kind: "summary", text: summaryText })
            : prev.stream,
          updatedAt: now,
        };
        changed = true;
      }
      continue;
    }

    const startedAt = normalizeWireTimestamp(delegation.dispatched_at, now);
    const updatedAt = normalizeWireTimestamp(delegation.completed_at, startedAt);
    const durationSeconds =
      typeof delegation.dispatched_at === "number" &&
      typeof delegation.completed_at === "number" &&
      Number.isFinite(delegation.dispatched_at) &&
      Number.isFinite(delegation.completed_at) &&
      delegation.completed_at >= delegation.dispatched_at
        ? Math.round(
            delegation.completed_at < 1_000_000_000_000
              ? delegation.completed_at - delegation.dispatched_at
              : (delegation.completed_at - delegation.dispatched_at) / 1000,
          )
        : undefined;
    const summaryText = errorText ? compactSummary(errorText) : "";
    const failedRow: SubagentProgress = {
      id: rowId,
      parentId: null,
      goal: delegationGoal || "子任务",
      status: "failed",
      taskCount: 1,
      taskIndex,
      taskIndexAuthoritative: true,
      startedAt,
      updatedAt,
      durationSeconds,
      filesRead: [],
      filesWritten: [],
      summary: errorText || undefined,
      stream: summaryText ? [{ at: updatedAt, isError: true, kind: "summary", text: summaryText }] : [],
      delegationId,
    };
    indexById.set(rowId, next.length);
    next.push(failedRow);
    changed = true;
  }

  if (!changed) return prevList as SubagentProgress[];
  return next.length > MAX_ITEMS ? next.slice(-MAX_ITEMS) : next;
}
