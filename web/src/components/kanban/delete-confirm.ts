import { hashKey, type QueryClient } from "@tanstack/react-query";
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

function findBoardTasksById(board: KanbanBoard | undefined): Map<string, KanbanTask> {
  if (!board) return new Map();
  return new Map(board.columns.flatMap((col) => col.tasks.map((task) => [task.id, task] as const)));
}

/**
 * 在删除前校验 GET 挂起期间同步监听 board / detail 缓存变更：
 * 若 SSE 事件、兄弟 Move 或其他刷新在 await 期间已把目标任务更新为新身份或移除，
 * 立即标记冲突，确保旧校验响应返回后既不覆写较新缓存也不放行 DELETE。
 */
function createVerifyCacheWatcher(params: {
  archived: boolean;
  boardSlug: string;
  expected: readonly TaskIdentity[];
  qc: QueryClient;
  scope: string;
  source: "board" | "detail";
}) {
  const { archived, boardSlug, expected, qc, scope, source } = params;
  const primaryBoardKey = boardKey(scope, boardSlug, archived);
  const altBoardKey = boardKey(scope, boardSlug, !archived);
  const primaryBoardHash = hashKey(primaryBoardKey);
  const altBoardHash = hashKey(altBoardKey);

  const primaryBoardStateBefore = qc.getQueryState(primaryBoardKey);
  const primaryBoardUpdatedAtBefore = primaryBoardStateBefore?.dataUpdatedAt ?? 0;
  const primaryBoardDataBefore = qc.getQueryData<KanbanBoard>(primaryBoardKey);
  const primaryBoardExistedBefore = primaryBoardDataBefore !== undefined;
  const primaryBoardTasksBefore = findBoardTasksById(primaryBoardDataBefore);
  const altBoardUpdatedAtBefore = qc.getQueryState(altBoardKey)?.dataUpdatedAt ?? 0;

  const taskHashToExpected = new Map<string, TaskIdentity>();
  const detailBefore = new Map<string, { existed: boolean; updatedAt: number }>();
  for (const item of expected) {
    const tKey = taskKey(scope, boardSlug, item.id);
    taskHashToExpected.set(hashKey(tKey), item);
    detailBefore.set(item.id, {
      existed: qc.getQueryData<KanbanTaskDetail>(tKey) !== undefined,
      updatedAt: qc.getQueryState(tKey)?.dataUpdatedAt ?? 0,
    });
  }

  let conflictDuringAwait = false;
  let newerBoardSawConflict = false;
  let newerDetailSawConflict = false;

  const checkPreAwait = (): boolean => {
    if (source === "board") {
      const cachedBoard = qc.getQueryData<KanbanBoard>(primaryBoardKey);
      if (cachedBoard) {
        const byId = findBoardTasksById(cachedBoard);
        if (expected.some((item) => !taskIdentityMatches(item, byId.get(item.id)))) {
          return false;
        }
      }
      for (const item of expected) {
        const tKey = taskKey(scope, boardSlug, item.id);
        const cachedDetail = qc.getQueryData<KanbanTaskDetail>(tKey);
        const detailUpdatedAt = qc.getQueryState(tKey)?.dataUpdatedAt ?? 0;
        if (cachedDetail && !taskIdentityMatches(item, cachedDetail.task) && detailUpdatedAt > primaryBoardUpdatedAtBefore) {
          reconcileBoardCachesFromDetail(qc, scope, boardSlug, cachedDetail);
          return false;
        }
      }
      return true;
    }

    const item = expected[0];
    const tKey = taskKey(scope, boardSlug, item.id);
    const cachedDetail = qc.getQueryData<KanbanTaskDetail>(tKey);
    const detailUpdatedAt = detailBefore.get(item.id)?.updatedAt ?? 0;
    if (cachedDetail && !taskIdentityMatches(item, cachedDetail.task)) {
      return false;
    }
    for (const flag of [false, true]) {
      const bKey = boardKey(scope, boardSlug, flag);
      const cachedBoard = qc.getQueryData<KanbanBoard>(bKey);
      const bUpdatedAt = qc.getQueryState(bKey)?.dataUpdatedAt ?? 0;
      const card = findBoardTasksById(cachedBoard).get(item.id);
      if (card && !taskIdentityMatches(item, card) && bUpdatedAt > detailUpdatedAt) {
        qc.removeQueries({ queryKey: tKey });
        qc.removeQueries({ queryKey: logKey(scope, boardSlug, item.id) });
        return false;
      }
    }
    return true;
  };

  const unsub = qc.getQueryCache().subscribe((event) => {
    const qHash = event.query.queryHash;
    if (qHash === primaryBoardHash || qHash === altBoardHash) {
      if (event.type === "removed") {
        if (qHash === primaryBoardHash) {
          conflictDuringAwait = true;
          newerBoardSawConflict = true;
        }
        return;
      }
      if (event.type === "updated" && event.action.type === "success") {
        const nextBoard = event.query.state.data as KanbanBoard | undefined;
        const byId = findBoardTasksById(nextBoard);
        const conflicted = expected.some((item) => {
          const actual = byId.get(item.id);
          if (!actual) {
            return qHash === primaryBoardHash && (source === "board" || primaryBoardTasksBefore.has(item.id));
          }
          return !taskIdentityMatches(item, actual);
        });
        if (conflicted) {
          conflictDuringAwait = true;
          newerBoardSawConflict = true;
        }
      }
      return;
    }

    const expectedTask = taskHashToExpected.get(qHash);
    if (!expectedTask) return;
    if (event.type === "removed") {
      conflictDuringAwait = true;
      newerDetailSawConflict = true;
      return;
    }
    if (event.type === "updated" && event.action.type === "success") {
      const nextDetail = event.query.state.data as KanbanTaskDetail | undefined;
      if (!nextDetail?.task || !taskIdentityMatches(expectedTask, nextDetail.task)) {
        conflictDuringAwait = true;
        newerDetailSawConflict = true;
      }
    }
  });

  const refreshLaggingViews = () => {
    if (newerDetailSawConflict) {
      const curBoard = qc.getQueryData<KanbanBoard>(primaryBoardKey);
      const byId = findBoardTasksById(curBoard);
      if (expected.some((item) => taskIdentityMatches(item, byId.get(item.id)))) {
        void qc.invalidateQueries({ queryKey: [...boardKeyPrefix(scope), boardSlug] });
      }
    }
    if (newerBoardSawConflict) {
      for (const item of expected) {
        const tKey = taskKey(scope, boardSlug, item.id);
        const curDetail = qc.getQueryData<KanbanTaskDetail>(tKey);
        if (curDetail && taskIdentityMatches(item, curDetail.task)) {
          void qc.invalidateQueries({ queryKey: tKey });
        }
      }
    }
  };

  const hasPostAwaitConflict = (): boolean => {
    if (conflictDuringAwait) {
      refreshLaggingViews();
      return true;
    }

    const curPrimaryBoard = qc.getQueryData<KanbanBoard>(primaryBoardKey);
    const curPrimaryBoardUpdatedAt = qc.getQueryState(primaryBoardKey)?.dataUpdatedAt ?? 0;
    if (primaryBoardExistedBefore && !curPrimaryBoard) {
      newerBoardSawConflict = true;
      refreshLaggingViews();
      return true;
    }
    if (curPrimaryBoard) {
      const byId = findBoardTasksById(curPrimaryBoard);
      const conflicted = expected.some((item) => {
        const actual = byId.get(item.id);
        if (!actual) return source === "board" || primaryBoardTasksBefore.has(item.id);
        return !taskIdentityMatches(item, actual);
      });
      if (
        conflicted &&
        (source === "board" ||
          !primaryBoardExistedBefore ||
          curPrimaryBoardUpdatedAt > primaryBoardUpdatedAtBefore ||
          curPrimaryBoardUpdatedAt > (detailBefore.get(expected[0].id)?.updatedAt ?? 0))
      ) {
        newerBoardSawConflict = true;
        refreshLaggingViews();
        return true;
      }
    }

    const curAltBoard = qc.getQueryData<KanbanBoard>(altBoardKey);
    const curAltBoardUpdatedAt = qc.getQueryState(altBoardKey)?.dataUpdatedAt ?? 0;
    if (curAltBoard && curAltBoardUpdatedAt > altBoardUpdatedAtBefore) {
      const byId = findBoardTasksById(curAltBoard);
      if (expected.some((item) => byId.has(item.id) && !taskIdentityMatches(item, byId.get(item.id)))) {
        newerBoardSawConflict = true;
        refreshLaggingViews();
        return true;
      }
    }

    for (const item of expected) {
      const tKey = taskKey(scope, boardSlug, item.id);
      const curDetail = qc.getQueryData<KanbanTaskDetail>(tKey);
      const curDetailUpdatedAt = qc.getQueryState(tKey)?.dataUpdatedAt ?? 0;
      const before = detailBefore.get(item.id)!;
      if (before.existed && !curDetail) {
        newerDetailSawConflict = true;
        refreshLaggingViews();
        return true;
      }
      if (curDetail && !taskIdentityMatches(item, curDetail.task)) {
        const detailIsNewer =
          source === "detail" ||
          !before.existed ||
          curDetailUpdatedAt > before.updatedAt ||
          curDetailUpdatedAt > primaryBoardUpdatedAtBefore;
        if (detailIsNewer) {
          newerDetailSawConflict = true;
          refreshLaggingViews();
          return true;
        }
      }
    }
    return false;
  };

  return {
    checkPreAwait,
    hasPostAwaitConflict,
    dispose: () => unsub(),
  };
}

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
  const watcher = createVerifyCacheWatcher({
    archived,
    boardSlug: snapshot.boardSlug,
    expected,
    qc,
    scope,
    source: "board",
  });

  try {
    if (!watcher.checkPreAwait()) return { ok: false, reason: "mismatch" };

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
    // await 期间本地缓存已被更新为新身份或移除时，保留较新缓存、禁止旧响应覆写并中止整批删除。
    if (watcher.hasPostAwaitConflict()) return { ok: false, reason: "mismatch" };

    reconcileDetailCachesFromBoard(qc, scope, snapshot.boardSlug, freshBoard);

    const freshById = findBoardTasksById(freshBoard);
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
  } finally {
    watcher.dispose();
  }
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
  const watcher = createVerifyCacheWatcher({
    archived: false,
    boardSlug: snapshot.boardSlug,
    expected: [expected],
    qc,
    scope,
    source: "detail",
  });

  try {
    if (!watcher.checkPreAwait()) return { ok: false, reason: "mismatch" };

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
    // await 期间本地 board/detail 缓存已更新为新身份或移除时，保留较新缓存并中止删除。
    if (watcher.hasPostAwaitConflict()) return { ok: false, reason: "mismatch" };

    reconcileBoardCachesFromDetail(qc, scope, snapshot.boardSlug, freshDetail);

    if (!taskIdentityMatches(expected, freshDetail.task)) {
      qc.setQueryData(key, freshDetail);
      void qc.invalidateQueries({ queryKey: [...boardKeyPrefix(scope), snapshot.boardSlug] });
      return { ok: false, reason: "mismatch" };
    }
    return { ok: true };
  } finally {
    watcher.dispose();
  }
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
