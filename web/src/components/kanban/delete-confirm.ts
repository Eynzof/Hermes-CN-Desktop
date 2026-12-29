import type { QueryClient } from "@tanstack/react-query";
import type { ConfirmDialogSpec } from "@/components/ui/confirm-dialog";
import {
  boardKey,
  boardKeyPrefix,
  boardsKey,
  fetchBoard,
  fetchTask,
  getBoardEpoch,
  logKey,
  taskKey,
} from "@/lib/kanban/api";
import { atom } from "@/lib/kanban/store";
import type { KanbanBoard, KanbanTask, KanbanTaskDetail } from "@/lib/kanban/types";
import type { BoardOwnershipSnapshot, KanbanBoardOwnership } from "./board-ownership";

export interface TaskIdentity {
  id: string;
  title: string;
  body?: null | string;
  createdAt?: number;
  updatedAt?: unknown;
}

export function captureTaskIdentity(task: Pick<KanbanTask, "id" | "title" | "body" | "created_at">): TaskIdentity {
  return {
    id: task.id,
    title: task.title ?? "",
    ...(task.body !== undefined ? { body: task.body ?? null } : {}),
    ...(task.created_at !== undefined ? { createdAt: task.created_at } : {}),
    ...("updated_at" in task ? { updatedAt: (task as { updated_at?: unknown }).updated_at } : {}),
  };
}

export function taskIdentityMatches(
  expected: TaskIdentity,
  actual: Pick<KanbanTask, "id" | "title" | "body" | "created_at"> | undefined,
): boolean {
  if (!actual || actual.id !== expected.id) return false;
  if ((actual.title ?? "") !== expected.title) return false;
  if (expected.createdAt !== undefined && actual.created_at !== expected.createdAt) return false;
  if (expected.body !== undefined && actual.body !== undefined && (actual.body ?? null) !== expected.body) {
    return false;
  }
  const actualUpdatedAt = (actual as { updated_at?: unknown }).updated_at;
  if (expected.updatedAt !== undefined && actualUpdatedAt !== expected.updatedAt) return false;
  return true;
}

/** 看板快照较新时，驱逐同一看板下身份已冲突的 task/log 详情缓存，避免 30s 窗口内抽屉继续展示旧任务。 */
export function reconcileDetailCachesFromBoard(
  qc: QueryClient,
  scope: string,
  boardSlug: string,
  board: KanbanBoard,
): void {
  if (!boardSlug) return;
  for (const col of board.columns) {
    for (const card of col.tasks) {
      const key = taskKey(scope, boardSlug, card.id);
      const cached = qc.getQueryData<KanbanTaskDetail>(key);
      if (cached && !taskIdentityMatches(captureTaskIdentity(card), cached.task)) {
        qc.removeQueries({ queryKey: key });
        qc.removeQueries({ queryKey: logKey(scope, boardSlug, card.id) });
      }
    }
  }
}

/** 详情快照较新时，立即把变化同步回 board 缓存并触发刷新，避免关闭抽屉后卡片仍显示旧标题。 */
export function reconcileBoardCachesFromDetail(
  qc: QueryClient,
  scope: string,
  boardSlug: string,
  detail: KanbanTaskDetail,
): void {
  if (!boardSlug || !detail?.task) return;
  const fresh = detail.task;
  const expected = captureTaskIdentity(fresh);
  let conflicted = false;
  for (const archived of [false, true]) {
    const key = boardKey(scope, boardSlug, archived);
    const cached = qc.getQueryData<KanbanBoard>(key);
    if (!cached) continue;
    let changed = false;
    const columns = cached.columns.map((col) => {
      let colChanged = false;
      const tasks = col.tasks.map((card) => {
        if (card.id !== fresh.id) return card;
        if (taskIdentityMatches(expected, card) && card.status === fresh.status) return card;
        colChanged = true;
        changed = true;
        return {
          ...card,
          title: fresh.title,
          status: fresh.status,
          ...(fresh.body !== undefined ? { body: fresh.body } : {}),
          ...(fresh.created_at !== undefined ? { created_at: fresh.created_at } : {}),
          ...(fresh.assignee !== undefined ? { assignee: fresh.assignee } : {}),
          ...(fresh.result !== undefined ? { result: fresh.result } : {}),
          ...(fresh.latest_summary !== undefined ? { latest_summary: fresh.latest_summary } : {}),
        };
      });
      return colChanged ? { ...col, tasks } : col;
    });
    if (changed) {
      conflicted = true;
      qc.setQueryData(key, { ...cached, columns });
    }
  }
  if (conflicted) {
    void qc.invalidateQueries({ queryKey: [...boardKeyPrefix(scope), boardSlug] });
  }
}

export type PreDeleteVerifyResult =
  | { ok: true }
  | { ok: false; reason: "stale-owner" }
  | { ok: false; reason: "mismatch" }
  | { ok: false; reason: "error"; error: unknown };

/** 卡片/批量删除前即时拉取非缓存权威 /board 核验全部待删任务身份，冲突或失败立即中止并刷新缓存。 */
export async function verifyBoardTasksBeforeDelete(params: {
  archived: boolean;
  expected: readonly TaskIdentity[];
  ownership: KanbanBoardOwnership;
  qc: QueryClient;
  scope: string;
  snapshot: BoardOwnershipSnapshot;
}): Promise<PreDeleteVerifyResult> {
  const { archived, expected, ownership, qc, scope, snapshot } = params;
  const isOwnerValid = () =>
    ownership.isMounted() &&
    getBoardEpoch(snapshot.boardSlug) === snapshot.epoch &&
    ownership.isValid(snapshot);

  if (!isOwnerValid()) return { ok: false, reason: "stale-owner" };

  const key = boardKey(scope, snapshot.boardSlug, archived);
  const cachedBoard = qc.getQueryData<KanbanBoard>(key);
  if (cachedBoard) {
    const cachedById = new Map(cachedBoard.columns.flatMap((col) => col.tasks.map((t) => [t.id, t] as const)));
    if (expected.some((item) => !taskIdentityMatches(item, cachedById.get(item.id)))) {
      return { ok: false, reason: "mismatch" };
    }
  }

  let freshBoard: KanbanBoard;
  try {
    freshBoard = await fetchBoard(archived, snapshot.boardSlug);
  } catch (error) {
    if (isOwnerValid()) {
      void qc.invalidateQueries({ queryKey: boardsKey(scope) });
      void qc.invalidateQueries({ queryKey: boardKeyPrefix(scope) });
    }
    return { ok: false, reason: "error", error };
  }

  if (!isOwnerValid()) return { ok: false, reason: "stale-owner" };
  reconcileDetailCachesFromBoard(qc, scope, snapshot.boardSlug, freshBoard);

  const freshById = new Map(freshBoard.columns.flatMap((col) => col.tasks.map((t) => [t.id, t] as const)));
  const mismatched = expected.filter((item) => !taskIdentityMatches(item, freshById.get(item.id)));
  if (mismatched.length > 0) {
    qc.setQueryData(key, freshBoard);
    for (const item of mismatched) {
      qc.removeQueries({ queryKey: taskKey(scope, snapshot.boardSlug, item.id) });
      qc.removeQueries({ queryKey: logKey(scope, snapshot.boardSlug, item.id) });
    }
    return { ok: false, reason: "mismatch" };
  }
  return { ok: true };
}

/** 抽屉删除前即时拉取非缓存权威 /tasks/:id 核验任务身份，冲突或失败立即中止并同步刷新双侧缓存。 */
export async function verifyTaskDetailBeforeDelete(params: {
  expected: TaskIdentity;
  ownership: KanbanBoardOwnership;
  qc: QueryClient;
  scope: string;
  snapshot: BoardOwnershipSnapshot;
}): Promise<PreDeleteVerifyResult> {
  const { expected, ownership, qc, scope, snapshot } = params;
  const isOwnerValid = () =>
    ownership.isMounted() &&
    getBoardEpoch(snapshot.boardSlug) === snapshot.epoch &&
    ownership.isValid(snapshot);

  if (!isOwnerValid()) return { ok: false, reason: "stale-owner" };

  const key = taskKey(scope, snapshot.boardSlug, expected.id);
  const cachedDetail = qc.getQueryData<KanbanTaskDetail>(key);
  if (cachedDetail && !taskIdentityMatches(expected, cachedDetail.task)) {
    return { ok: false, reason: "mismatch" };
  }

  let freshDetail: KanbanTaskDetail;
  try {
    freshDetail = await fetchTask(expected.id, snapshot.boardSlug);
  } catch (error) {
    if (isOwnerValid()) {
      void qc.invalidateQueries({ queryKey: boardsKey(scope) });
      void qc.invalidateQueries({ queryKey: boardKeyPrefix(scope) });
      void qc.invalidateQueries({ queryKey: key });
    }
    return { ok: false, reason: "error", error };
  }

  if (!isOwnerValid()) return { ok: false, reason: "stale-owner" };
  reconcileBoardCachesFromDetail(qc, scope, snapshot.boardSlug, freshDetail);

  if (!taskIdentityMatches(expected, freshDetail.task)) {
    qc.setQueryData(key, freshDetail);
    void qc.invalidateQueries({ queryKey: [...boardKeyPrefix(scope), snapshot.boardSlug] });
    return { ok: false, reason: "mismatch" };
  }
  return { ok: true };
}

export function singleTaskDeleteConfirmSpec(titleOrId: string, status?: string): ConfirmDialogSpec {
  const label = titleOrId.trim() || "未命名任务";
  const runningHint = status === "running" ? "该任务当前正在运行，" : "";
  return {
    title: `删除任务「${label}」`,
    body: `${runningHint}删除后将永久移除该任务及其评论与运行记录，此操作不可撤销。`,
    confirmLabel: "确认删除",
    cancelLabel: "取消",
    danger: true,
  };
}

export function bulkTaskDeleteConfirmSpec(count: number, runningCount = 0): ConfirmDialogSpec {
  const runningHint = runningCount > 0 ? `其中包含 ${runningCount} 个正在运行的任务。` : "";
  return {
    title: `删除选中的 ${count} 个任务`,
    body: `${runningHint}删除后将永久移除这 ${count} 个任务及其评论与运行记录，此操作不可撤销。`,
    confirmLabel: "确认删除",
    cancelLabel: "取消",
    danger: true,
  };
}

// 跨入口（卡片右键 / 抽屉 / 批量条）共享的同步删除锁，按 (boardSlug, taskId) 隔离。
export const taskDeleteLockKey = (boardSlug: string, taskId: string): string =>
  `${boardSlug}\0${taskId}`;

const activeDeleteLocks = new Set<string>();
export const $pendingTaskDeletes = atom<ReadonlySet<string>>(new Set());

export function isTaskDeleteLocked(boardSlug: string, taskId: string): boolean {
  return activeDeleteLocks.has(taskDeleteLockKey(boardSlug, taskId));
}

export function tryAcquireTaskDeleteLocks(boardSlug: string, taskIds: readonly string[]): string[] | null {
  const keys = taskIds.map((id) => taskDeleteLockKey(boardSlug, id));
  if (keys.some((key) => activeDeleteLocks.has(key))) return null;
  for (const key of keys) activeDeleteLocks.add(key);
  $pendingTaskDeletes.set(new Set(activeDeleteLocks));
  return keys;
}

export function releaseTaskDeleteLocks(keys: readonly string[]): void {
  let changed = false;
  for (const key of keys) {
    if (activeDeleteLocks.delete(key)) changed = true;
  }
  if (changed) $pendingTaskDeletes.set(new Set(activeDeleteLocks));
}
