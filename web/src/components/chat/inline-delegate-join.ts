import { explicitProfile } from "@/lib/session-profile";
import { toolResultError } from "@/lib/tool-result";
import {
  subagentsForProfile,
  type SubagentProgress,
  type SubagentStatus,
} from "@/stores/subagents";
import type { ChatToolItem } from "./chat-types";
import { prepareSubagentTrace } from "./subagent-trace-format";

export interface InlineDelegateRow {
  key: string;
  /** Real or synthetic subagent_id when known; undefined for legacy/refused rows with no id. */
  subagentId?: string;
  /** Joined live SubagentProgress entry when matched in the session store. */
  live?: SubagentProgress;
  /** Reconstructed progress snapshot for historical rows with a known subagent_id. */
  fallbackProgress?: SubagentProgress;
  goal: string;
  model?: string;
  mode?: "fork" | "fresh";
  status: SubagentStatus;
  activity: string;
  isError: boolean;
  startedAt: number;
  durationSeconds?: number;
  summary?: string;
  taskIndex: number;
  canOpenDetail: boolean;
}

export interface InlineDelegateBatch {
  delegationId?: string;
  rows: InlineDelegateRow[];
  activeOrErr: InlineDelegateRow[];
  completed: InlineDelegateRow[];
  failedCount: number;
  runningCount: number;
  completedCount: number;
  hasFork: boolean;
}

export interface BuildInlineDelegateBatchOptions {
  /** Whether initial `subagent.list` hydration has settled for this (sessionId, ownerProfile). */
  hydrated?: boolean;
  /** Reference wall-clock ms (defaults to `Date.now()`); injectable for deterministic tests. */
  now?: number;
}

const CONTROL_ONLY_ACTIONS = new Set(["list", "steer", "stop"]);
const TERMINAL_STATUSES: ReadonlySet<SubagentStatus> = new Set([
  "completed",
  "failed",
  "interrupted",
]);
const WINDOW_PRE_SLACK_MS = 2_000;
const WINDOW_POST_SLACK_MS = 5_000;
/** Only a very recently dispatched background call stays provisionally running pre-hydration. */
const FRESH_DISPATCH_WINDOW_MS = 60_000;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function parseMaybeRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed || (trimmed[0] !== "{" && trimmed[0] !== "[")) return {};
    try {
      return asRecord(JSON.parse(trimmed));
    } catch {
      return {};
    }
  }
  return asRecord(value);
}

function firstStr(...candidates: unknown[]): string {
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return "";
}

function finiteNum(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function normalizeStatus(value: unknown): SubagentStatus | undefined {
  if (typeof value !== "string") return undefined;
  const s = value.trim().toLowerCase();
  if (s === "completed" || s === "done" || s === "ok" || s === "success") return "completed";
  if (s === "failed" || s === "error" || s === "timeout" || s === "timed_out") return "failed";
  if (s === "interrupted" || s === "cancelled" || s === "canceled" || s === "stopped") {
    return "interrupted";
  }
  if (s === "queued" || s === "pending") return "queued";
  if (s === "running" || s === "dispatched" || s === "in_progress") return "running";
  return undefined;
}

function normalizeMode(value: unknown): "fork" | "fresh" | undefined {
  if (typeof value !== "string") return undefined;
  const lower = value.trim().toLowerCase();
  if (lower === "fork" || lower === "cache_fork" || lower === "cache_parity_fork") return "fork";
  if (lower === "fresh" || lower === "isolated") return "fresh";
  return undefined;
}

function collapseOneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * True when a `delegate_task` tool item represents a delegation spawn (or resume)
 * that should render as a Layer 1 InlineDelegateCard rather than a generic tool row.
 * Inline control calls (`action: "list" | "steer" | "stop"`) stay compact tool rows.
 */
export function isDelegateSpawnTool(tool: Pick<ChatToolItem, "name" | "arguments">): boolean {
  if (tool.name !== "delegate_task") return false;
  const action =
    typeof tool.arguments?.action === "string"
      ? tool.arguments.action.trim().toLowerCase()
      : "";
  if (action && CONTROL_ONLY_ACTIONS.has(action)) return false;
  return true;
}

function resolveLiveActivityLine(
  item: SubagentProgress,
  fallbackSummary?: string,
  fallbackError?: string,
): { text: string; isError: boolean } {
  const trace = prepareSubagentTrace(item.stream, item.status, item.currentTool);
  if (item.status === "running" || item.status === "queued") {
    if (trace.live?.text) return { text: trace.live.text, isError: false };
    if (item.lastTool) return { text: `正在调用 ${item.lastTool}`, isError: false };
    return { text: item.status === "queued" ? "排队等待执行…" : "运行中…", isError: false };
  }
  const summary = trace.summaries.at(-1)?.text || item.summary || fallbackError || fallbackSummary;
  if (summary) {
    return { text: collapseOneLine(summary), isError: item.status === "failed" };
  }
  if (item.status === "failed") return { text: "子任务异常中止", isError: true };
  if (item.status === "interrupted") return { text: "已手动停止", isError: false };
  return { text: "已完成，结果已回流主会话", isError: false };
}

function resolveStaticActivityLine(
  status: SubagentStatus,
  summary?: string,
  errorText?: string,
): { text: string; isError: boolean } {
  if (status === "running" || status === "queued") {
    return { text: status === "queued" ? "排队等待执行…" : "子任务运行中…", isError: false };
  }
  if (status === "failed") {
    const msg = errorText || summary;
    return { text: msg ? collapseOneLine(msg) : "子任务异常中止", isError: true };
  }
  if (status === "interrupted") {
    const msg = errorText || summary;
    return { text: msg ? collapseOneLine(msg) : "已手动停止", isError: false };
  }
  if (summary) {
    return { text: collapseOneLine(summary), isError: false };
  }
  return { text: "已完成，结果已回流主会话", isError: false };
}

function rowSeverityRank(status: SubagentStatus): number {
  if (status === "failed" || status === "interrupted") return 0;
  if (status === "queued") return 1;
  if (status === "running") return 2;
  return 3;
}

/**
 * Joins a `delegate_task` tool call (`args` + `result`) with profile-scoped live
 * `SubagentProgress[]` from `subagentsBySessionAtom`.
 *
 * Matching precedence (strict anti-collision):
 * 1. Exact `subagent_id` — when `delegation_id` is known on both sides, requires matching
 *    `delegation_id` so `action: "continue"` (which reuses `subagent_id` with a new
 *    `delegation_id`) never cross-joins or retroactively corrupts earlier batch cards.
 * 2. Exact `delegation_id` + `task_index` (or exact `delegation:{id}:{idx}`)
 * 3. Exact synthetic `delegate-tool:{tool_id}:{idx}`
 * 4. Time-window-bounded `(taskCount, taskIndex, goal)` fallback ONLY when neither
 *    `subagent_id` nor `delegation_id` is known on the tool call yet (mid-flight spawn).
 */
export function buildInlineDelegateBatch(
  tool: ChatToolItem,
  liveSubagents: readonly SubagentProgress[],
  ownerProfile?: string | null,
  options?: BuildInlineDelegateBatchOptions,
): InlineDelegateBatch {
  const scopedLive =
    ownerProfile !== undefined ? subagentsForProfile(liveSubagents, ownerProfile) : liveSubagents;
  const now = options?.now ?? Date.now();
  const hydrated = options?.hydrated;
  const args = asRecord(tool.arguments);
  const isContinueAction =
    typeof args.action === "string" && args.action.trim().toLowerCase() === "continue";
  const continueMessage = isContinueAction ? firstStr(args.message) : "";
  const rawResult = tool.summary ?? tool.preview;
  const result = parseMaybeRecord(rawResult);
  const resultErr = toolResultError(rawResult) || firstStr(result.error, tool.error);

  const batchDelegationId = firstStr(result.delegation_id, args.delegation_id) || undefined;
  const batchDelegationIds = new Set<string>();
  if (batchDelegationId) batchDelegationIds.add(batchDelegationId);

  const unitDelegationByIndex = new Map<number, string>();
  if (Array.isArray(result.units)) {
    for (const rawUnit of result.units) {
      const unit = asRecord(rawUnit);
      const uid = firstStr(unit.delegation_id);
      if (!uid) continue;
      batchDelegationIds.add(uid);
      if (Array.isArray(unit.task_indexes)) {
        for (const rawIdx of unit.task_indexes) {
          const idx = finiteNum(rawIdx);
          if (idx !== undefined) unitDelegationByIndex.set(idx, uid);
        }
      }
    }
  }

  const resultSubagentIds: string[] = Array.isArray(result.subagent_ids)
    ? result.subagent_ids.map((id) => (typeof id === "string" ? id.trim() : ""))
    : [];
  const resultGoals: string[] = Array.isArray(result.goals)
    ? result.goals.map((g) => (typeof g === "string" ? g.trim() : ""))
    : [];

  const resultEntriesByIndex = new Map<number, Record<string, unknown>>();
  const refusedIndexes = new Set<number>();
  const collectResultArray = (arr: unknown, defaultPos = true, markRefused = false) => {
    if (!Array.isArray(arr)) return;
    arr.forEach((raw, pos) => {
      const rec = parseMaybeRecord(raw);
      if (Object.keys(rec).length === 0) return;
      const idx = finiteNum(rec.task_index) ?? (defaultPos ? pos : -1);
      if (idx < 0) return;
      const did = firstStr(rec.delegation_id);
      if (did) batchDelegationIds.add(did);
      if (markRefused) refusedIndexes.add(idx);
      resultEntriesByIndex.set(idx, rec);
    });
  };
  collectResultArray(result.results);
  collectResultArray(result.inline_results);
  collectResultArray(result.refused, false, true);

  const rawArgTasks = Array.isArray(args.tasks) ? args.tasks.map(parseMaybeRecord) : [];
  const maxResultIdx =
    resultEntriesByIndex.size > 0 ? Math.max(...resultEntriesByIndex.keys()) + 1 : 0;
  const slotCount = Math.max(
    rawArgTasks.length,
    maxResultIdx,
    resultSubagentIds.length + refusedIndexes.size,
    resultGoals.length,
    1,
  );

  const isDispatched =
    typeof result.status === "string" && result.status.trim().toLowerCase() === "dispatched";
  // Background dispatch results stay persisted in SQLite forever as `status: "dispatched"`.
  // Only treat an unmatched dispatched slot as provisionally running while the tool call
  // itself is running OR before initial hydration settles on a freshly dispatched call.
  const dispatchAnchorMs = tool.completedAt ?? tool.startedAt;
  const isFreshlyDispatched =
    dispatchAnchorMs > 0 &&
    now >= dispatchAnchorMs &&
    now - dispatchAnchorMs < FRESH_DISPATCH_WINDOW_MS;
  const allowProvisionalDispatchedRunning =
    tool.status === "running" || (hydrated === false && isFreshlyDispatched);

  const topModel = firstStr(args.model, result.model) || undefined;
  const topMode = normalizeMode(args.mode ?? result.mode);
  const claimedLiveIds = new Set<string>();
  let inferredBatchDelegationId: string | undefined;
  let runnableSubagentCursor = 0;

  const isWithinToolWindow = (live: SubagentProgress): boolean => {
    const startMin = tool.startedAt - WINDOW_PRE_SLACK_MS;
    const endMax =
      tool.completedAt !== undefined
        ? tool.completedAt + WINDOW_POST_SLACK_MS
        : tool.status === "running"
          ? Number.POSITIVE_INFINITY
          : tool.startedAt + WINDOW_POST_SLACK_MS;
    return live.startedAt >= startMin && live.startedAt <= endMax;
  };

  const rows: InlineDelegateRow[] = [];

  for (let idx = 0; idx < slotCount; idx += 1) {
    const argTask = rawArgTasks[idx] ?? (slotCount === 1 ? args : {});
    const resEntry = resultEntriesByIndex.get(idx);
    const isRefused = refusedIndexes.has(idx);
    const isSingleFlat = slotCount === 1 && !resEntry;

    // In Core, `result.subagent_ids` contains ONLY runnable children (refused tasks are omitted).
    const positionalSubagentId = isRefused
      ? undefined
      : (resultSubagentIds[runnableSubagentCursor++] || undefined);

    const explicitSubagentId = isRefused
      ? firstStr(resEntry?.subagent_id) || undefined
      : firstStr(
          resEntry?.subagent_id,
          positionalSubagentId,
          argTask.subagent_id,
          isSingleFlat ? result.subagent_id : undefined,
        ) || undefined;
    const slotDelegationId =
      firstStr(
        resEntry?.delegation_id,
        unitDelegationByIndex.get(idx),
        batchDelegationId,
      ) || undefined;

    const staticGoal =
      firstStr(
        isContinueAction ? continueMessage : undefined,
        argTask.goal,
        resEntry?.goal,
        resultGoals[idx],
        slotCount === 1 ? args.goal : undefined,
        slotCount === 1 ? tool.context : undefined,
      ) || `子任务 ${idx + 1}`;
    const staticModel =
      firstStr(
        resEntry?.model,
        argTask.model,
        isSingleFlat ? result.model : undefined,
        topModel,
      ) || undefined;
    const mode = normalizeMode(resEntry?.mode ?? argTask.mode) ?? topMode;

    const explicitStatus = normalizeStatus(
      resEntry?.status ?? (isSingleFlat && !isDispatched ? result.status : undefined),
    );
    const staticStatus: SubagentStatus =
      explicitStatus ??
      (isRefused
        ? "failed"
        : isDispatched
          ? allowProvisionalDispatchedRunning
            ? "running"
            : "completed"
          : tool.status === "running"
            ? "running"
            : tool.status === "error" || Boolean(resultErr)
              ? "failed"
              : "completed");

    const staticError =
      firstStr(
        resEntry?.error,
        resEntry?.failure_reason,
        staticStatus === "failed" ? resultErr : undefined,
      ) || undefined;
    const staticSummary =
      firstStr(
        resEntry?.summary,
        isSingleFlat && !isDispatched ? result.summary : undefined,
      ) || undefined;
    // Never derive subagent duration from `completedAt - startedAt` on a background dispatch
    // (that measures only the dispatch RPC latency, not the child's execution time).
    const staticDuration =
      finiteNum(resEntry?.duration_seconds) ??
      (isSingleFlat ? finiteNum(result.duration_seconds) : undefined) ??
      (!isDispatched &&
      slotCount === 1 &&
      tool.completedAt !== undefined &&
      tool.completedAt >= tool.startedAt
        ? Math.round((tool.completedAt - tool.startedAt) / 1000)
        : undefined);

    // Match live SubagentProgress strictly without cross-batch or continue-reuse collisions.
    let matchedLive: SubagentProgress | undefined;

    // 1. Exact subagent_id match (fenced by delegation_id and continue-running recency)
    if (explicitSubagentId) {
      const allowedDelegations = slotDelegationId
        ? new Set([slotDelegationId, ...batchDelegationIds])
        : batchDelegationIds;
      matchedLive = scopedLive.find((item) => {
        if (claimedLiveIds.has(item.id) || item.id !== explicitSubagentId) return false;
        if (
          allowedDelegations.size > 0 &&
          item.delegationId &&
          !allowedDelegations.has(item.delegationId)
        ) {
          return false;
        }
        if (isContinueAction && tool.status === "running" && TERMINAL_STATUSES.has(item.status)) {
          return false;
        }
        if (
          isContinueAction &&
          (tool.status === "running" || !item.delegationId) &&
          item.startedAt < tool.startedAt - WINDOW_PRE_SLACK_MS
        ) {
          return false;
        }
        // Prevent an already-completed earlier batch card from adopting a later reused-id run
        // whose live event hasn't stamped its new delegationId yet.
        if (
          !isContinueAction &&
          !isDispatched &&
          tool.status !== "running" &&
          tool.completedAt !== undefined &&
          !item.delegationId &&
          item.startedAt > tool.completedAt + WINDOW_POST_SLACK_MS
        ) {
          return false;
        }
        return true;
      });
    }

    // 2. Exact delegation_id match
    if (!matchedLive && !isRefused && (slotDelegationId || batchDelegationIds.size > 0)) {
      const targetDelegationIds = slotDelegationId
        ? new Set([slotDelegationId, ...batchDelegationIds])
        : batchDelegationIds;
      const syntheticDelegationRowId = slotDelegationId
        ? `delegation:${slotDelegationId}:${idx}`
        : undefined;
      matchedLive = scopedLive.find((item) => {
        if (claimedLiveIds.has(item.id)) return false;
        if (syntheticDelegationRowId && item.id === syntheticDelegationRowId) return true;
        if (!item.delegationId || !targetDelegationIds.has(item.delegationId)) return false;
        if (item.taskIndexAuthoritative !== false) return item.taskIndex === idx;
        return item.goal.trim() === staticGoal.trim();
      });
    }

    // 3. Exact synthetic delegate-tool fallback match
    if (!matchedLive && !isRefused) {
      const syntheticToolId = `delegate-tool:${tool.tool_id}:${idx}`;
      matchedLive = scopedLive.find(
        (item) => !claimedLiveIds.has(item.id) && item.id === syntheticToolId,
      );
    }

    // 4. Mid-flight live match ONLY when tool call has neither subagent_id nor delegation_id yet
    if (!matchedLive && !isRefused && !explicitSubagentId && batchDelegationIds.size === 0) {
      matchedLive = scopedLive.find((item) => {
        if (claimedLiveIds.has(item.id)) return false;
        if (
          inferredBatchDelegationId &&
          item.delegationId &&
          item.delegationId !== inferredBatchDelegationId
        ) {
          return false;
        }
        if (!isWithinToolWindow(item)) return false;
        if (item.goal.trim() !== staticGoal.trim()) return false;
        if (item.taskIndexAuthoritative !== false) {
          if (slotCount > 1 && item.taskCount !== slotCount) return false;
          if (item.taskIndex !== idx) return false;
        }
        return true;
      });
      if (matchedLive?.delegationId) {
        inferredBatchDelegationId = matchedLive.delegationId;
      }
    }

    if (matchedLive) {
      claimedLiveIds.add(matchedLive.id);
    }

    const effectiveId = matchedLive?.id ?? explicitSubagentId;
    const effectiveStatus = matchedLive?.status ?? staticStatus;
    const effectiveGoal =
      isContinueAction && continueMessage
        ? continueMessage
        : (matchedLive?.goal || staticGoal);
    const effectiveModel = matchedLive?.model || staticModel;
    const effectiveDuration = matchedLive?.durationSeconds ?? staticDuration;
    const effectiveSummary = matchedLive?.summary || staticError || staticSummary;
    const activity = matchedLive
      ? resolveLiveActivityLine(matchedLive, staticSummary, staticError)
      : resolveStaticActivityLine(effectiveStatus, staticSummary, staticError);

    const fallbackProgress: SubagentProgress | undefined =
      !matchedLive && effectiveId
        ? {
            id: effectiveId,
            profile: ownerProfile !== undefined ? explicitProfile(ownerProfile) : undefined,
            parentId: null,
            goal: effectiveGoal,
            model: effectiveModel,
            status: effectiveStatus,
            taskCount: slotCount,
            taskIndex: idx,
            taskIndexAuthoritative: true,
            startedAt: tool.startedAt,
            updatedAt: tool.completedAt ?? tool.startedAt,
            durationSeconds: effectiveDuration,
            inputTokens: finiteNum(resEntry?.input_tokens),
            outputTokens: finiteNum(resEntry?.output_tokens),
            toolCount: finiteNum(resEntry?.tool_count),
            filesRead: [],
            filesWritten: [],
            stream: [],
            summary: effectiveSummary,
            childSessionId: firstStr(resEntry?.child_session_id) || undefined,
            delegationId: slotDelegationId,
          }
        : undefined;

    rows.push({
      key: effectiveId ?? `${tool.tool_id}:${idx}`,
      subagentId: effectiveId,
      live: matchedLive,
      fallbackProgress,
      goal: effectiveGoal,
      model: effectiveModel,
      mode,
      status: effectiveStatus,
      activity: activity.text,
      isError: activity.isError,
      startedAt: matchedLive?.startedAt ?? tool.startedAt,
      durationSeconds: effectiveDuration,
      summary: effectiveSummary,
      taskIndex: idx,
      canOpenDetail: Boolean(effectiveId),
    });
  }

  // Append any extra live children carrying this exact batch's delegation_id (e.g. if args were truncated).
  if (batchDelegationIds.size > 0) {
    for (const live of scopedLive) {
      if (claimedLiveIds.has(live.id)) continue;
      if (!live.delegationId || !batchDelegationIds.has(live.delegationId)) continue;
      claimedLiveIds.add(live.id);
      const activity = resolveLiveActivityLine(live);
      rows.push({
        key: live.id,
        subagentId: live.id,
        live,
        goal: live.goal,
        model: live.model,
        status: live.status,
        activity: activity.text,
        isError: activity.isError,
        startedAt: live.startedAt,
        durationSeconds: live.durationSeconds,
        summary: live.summary,
        taskIndex: live.taskIndex,
        canOpenDetail: true,
      });
    }
  }

  const ordered = [...rows].sort(
    (a, b) => rowSeverityRank(a.status) - rowSeverityRank(b.status) || a.taskIndex - b.taskIndex,
  );
  const activeOrErr = ordered.filter((row) => row.status !== "completed");
  const completed = ordered.filter((row) => row.status === "completed");

  const failedCount = ordered.filter(
    (row) => row.status === "failed" || row.status === "interrupted",
  ).length;
  const runningCount = ordered.filter(
    (row) => row.status === "running" || row.status === "queued",
  ).length;
  const completedCount = completed.length;

  return {
    delegationId: batchDelegationId,
    rows: ordered,
    activeOrErr,
    completed,
    failedCount,
    runningCount,
    completedCount,
    hasFork: ordered.some((row) => row.mode === "fork"),
  };
}
