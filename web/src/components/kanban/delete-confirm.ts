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
  archived?: boolean;
  body?: null | string;
  createdAt?: number;
  updatedAt?: unknown;
}

export function captureTaskIdentity(
  task: Pick<KanbanTask, "id" | "title" | "body" | "created_at"> & { status?: string },
): TaskIdentity {
  return {
    id: task.id,
    title: task.title ?? "",
    ...(task.status !== undefined ? { archived: task.status === "archived" } : {}),
    ...(task.body !== undefined ? { body: task.body ?? null } : {}),
    ...(task.created_at !== undefined ? { createdAt: task.created_at } : {}),
    ...("updated_at" in task ? { updatedAt: (task as { updated_at?: unknown }).updated_at } : {}),
  };
}

export function taskIdentityMatches(
  expected: TaskIdentity,
  actual: (Pick<KanbanTask, "id" | "title" | "body" | "created_at"> & { status?: string }) | undefined,
): boolean {
  if (!actual || actual.id !== expected.id) return false;
  if ((actual.title ?? "") !== expected.title) return false;
  if (expected.archived !== undefined && actual.status !== undefined && (actual.status === "archived") !== expected.archived) {
    return false;
  }
  if (expected.createdAt !== undefined && actual.created_at !== expected.createdAt) return false;
  if (expected.body !== undefined && actual.body !== undefined && (actual.body ?? null) !== expected.body) {
    return false;
  }
  const actualUpdatedAt = (actual as { updated_at?: unknown }).updated_at;
  if (expected.updatedAt !== undefined && actualUpdatedAt !== expected.updatedAt) return false;
  return true;
}

/** 看板快照较新时，驱逐同一看板下身份已冲突的 task/log 详情缓存；若为 include_archived=true 超集，同时驱逐已消失任务的详情缓存。 */
export function reconcileDetailCachesFromBoard(
  qc: QueryClient,
  scope: string,
  boardSlug: string,
  board: KanbanBoard,
  isSuperset = false,
): void {
  if (!boardSlug) return;
  const liveIds = new Set<string>();
  for (const col of board.columns) {
    for (const card of col.tasks) {
      liveIds.add(card.id);
      const key = taskKey(scope, boardSlug, card.id);
      const cached = qc.getQueryData<KanbanTaskDetail>(key);
      if (cached && !taskIdentityMatches(captureTaskIdentity(card), cached.task)) {
        qc.removeQueries({ queryKey: key });
        qc.removeQueries({ queryKey: logKey(scope, boardSlug, card.id) });
      }
    }
  }
  if (isSuperset) {
    for (const query of qc.getQueryCache().findAll({ queryKey: ["kanban", "task", scope, boardSlug] })) {
      const taskId = query.queryKey[4];
      if (typeof taskId === "string" && taskId && !liveIds.has(taskId)) {
        qc.removeQueries({ queryKey: query.queryKey });
        qc.removeQueries({ queryKey: logKey(scope, boardSlug, taskId) });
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
 * 判定看板快照是否与待删目标集合存在冲突：
 * - `include_archived=true` 为全量超集：缺失任一目标必然冲突；
 * - `include_archived=false` 为普通视图：缺失非归档目标判冲突（已归档目标本就不在普通视图中）；
 * - 任一视图中目标存在但身份字段变化均判冲突。
 */
function boardSnapshotConflicts(
  board: KanbanBoard | undefined,
  isSupersetArchivedView: boolean,
  expected: readonly TaskIdentity[],
): boolean {
  const byId = findBoardTasksById(board);
  return expected.some((item) => {
    const actual = byId.get(item.id);
    if (!actual) return isSupersetArchivedView || !item.archived;
    return !taskIdentityMatches(item, actual);
  });
}

function isCacheAsFreshAs(
  state: { dataUpdatedAt: number; isInvalidated: boolean } | undefined,
  baselineUpdatedAt: number,
): boolean {
  if (!state || state.dataUpdatedAt === 0) return false;
  return state.dataUpdatedAt > baselineUpdatedAt || (!state.isInvalidated && state.dataUpdatedAt === baselineUpdatedAt);
}

/**
 * 在删除前校验 GET 挂起期间同步监听双看板视图（normal + include_archived=true 超集）与 detail 缓存变更：
 * 若 SSE 事件、兄弟 Move、视图刷新或 404/错误在 await 期间已反映目标消失或身份变更，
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
  const normalBoardKey = boardKey(scope, boardSlug, false);
  const supersetBoardKey = boardKey(scope, boardSlug, true);
  const primaryBoardKey = archived ? supersetBoardKey : normalBoardKey;
  const normalBoardHash = hashKey(normalBoardKey);
  const supersetBoardHash = hashKey(supersetBoardKey);
  const primaryBoardHash = archived ? supersetBoardHash : normalBoardHash;

  const snapshotBoardState = (key: readonly unknown[]) => {
    const state = qc.getQueryState(key);
    return {
      dataUpdatedAt: state?.dataUpdatedAt ?? 0,
      errorUpdatedAt: state?.errorUpdatedAt ?? 0,
      existed: qc.getQueryData<KanbanBoard>(key) !== undefined,
    };
  };

  const boardBefore = new Map<boolean, { dataUpdatedAt: number; errorUpdatedAt: number; existed: boolean }>([
    [false, snapshotBoardState(normalBoardKey)],
    [true, snapshotBoardState(supersetBoardKey)],
  ]);

  const taskHashToExpected = new Map<string, TaskIdentity>();
  const detailBefore = new Map<string, { dataUpdatedAt: number; errorUpdatedAt: number; existed: boolean }>();
  for (const item of expected) {
    const tKey = taskKey(scope, boardSlug, item.id);
    const state = qc.getQueryState(tKey);
    taskHashToExpected.set(hashKey(tKey), item);
    detailBefore.set(item.id, {
      dataUpdatedAt: state?.dataUpdatedAt ?? 0,
      errorUpdatedAt: state?.errorUpdatedAt ?? 0,
      existed: qc.getQueryData<KanbanTaskDetail>(tKey) !== undefined,
    });
  }

  const baselineUpdatedAt =
    source === "board"
      ? (boardBefore.get(archived)?.dataUpdatedAt ?? 0)
      : (detailBefore.get(expected[0].id)?.dataUpdatedAt ?? 0);

  let conflictDuringAwait = false;

  // 仅刷新仍停留在旧身份的落后缓存，绝不覆写已包含更新态的视图。
  const refreshLaggingViews = () => {
    for (const flag of [false, true]) {
      const bKey = boardKey(scope, boardSlug, flag);
      const curBoard = qc.getQueryData<KanbanBoard>(bKey);
      if (curBoard && !boardSnapshotConflicts(curBoard, flag, expected)) {
        void qc.invalidateQueries({ queryKey: bKey });
      }
    }
    for (const item of expected) {
      const tKey = taskKey(scope, boardSlug, item.id);
      const curDetail = qc.getQueryData<KanbanTaskDetail>(tKey);
      if (curDetail && taskIdentityMatches(item, curDetail.task)) {
        void qc.invalidateQueries({ queryKey: tKey });
      }
    }
  };

  const checkPreAwait = (): boolean => {
    if (source === "board") {
      const primaryState = qc.getQueryState(primaryBoardKey);
      const cachedPrimary = qc.getQueryData<KanbanBoard>(primaryBoardKey);
      if (primaryState?.status === "error" && primaryState.errorUpdatedAt >= baselineUpdatedAt) {
        refreshLaggingViews();
        return false;
      }
      if (!cachedPrimary || boardSnapshotConflicts(cachedPrimary, archived, expected)) {
        refreshLaggingViews();
        return false;
      }
    } else {
      const item = expected[0];
      const tKey = taskKey(scope, boardSlug, item.id);
      const detailState = qc.getQueryState(tKey);
      const cachedDetail = qc.getQueryData<KanbanTaskDetail>(tKey);
      if (detailState?.status === "error" && detailState.errorUpdatedAt >= baselineUpdatedAt) {
        refreshLaggingViews();
        return false;
      }
      if (!cachedDetail || !taskIdentityMatches(item, cachedDetail.task)) {
        refreshLaggingViews();
        return false;
      }
    }

    for (const flag of [false, true]) {
      if (source === "board" && flag === archived) continue;
      const bKey = boardKey(scope, boardSlug, flag);
      const bState = qc.getQueryState(bKey);
      const cachedBoard = qc.getQueryData<KanbanBoard>(bKey);
      if (bState?.status === "error" && bState.errorUpdatedAt > baselineUpdatedAt) {
        refreshLaggingViews();
        return false;
      }
      if (
        cachedBoard &&
        isCacheAsFreshAs(bState, baselineUpdatedAt) &&
        boardSnapshotConflicts(cachedBoard, flag, expected)
      ) {
        if (source === "detail") {
          const item = expected[0];
          qc.removeQueries({ queryKey: taskKey(scope, boardSlug, item.id) });
          qc.removeQueries({ queryKey: logKey(scope, boardSlug, item.id) });
        }
        refreshLaggingViews();
        return false;
      }
    }

    if (source === "board") {
      for (const item of expected) {
        const tKey = taskKey(scope, boardSlug, item.id);
        const dState = qc.getQueryState(tKey);
        const cachedDetail = qc.getQueryData<KanbanTaskDetail>(tKey);
        if (dState?.status === "error" && dState.errorUpdatedAt > baselineUpdatedAt) {
          refreshLaggingViews();
          return false;
        }
        if (cachedDetail && !taskIdentityMatches(item, cachedDetail.task) && isCacheAsFreshAs(dState, baselineUpdatedAt)) {
          reconcileBoardCachesFromDetail(qc, scope, boardSlug, cachedDetail);
          refreshLaggingViews();
          return false;
        }
      }
    }
    return true;
  };

  const unsub = qc.getQueryCache().subscribe((event) => {
    const qHash = event.query.queryHash;
    if (qHash === normalBoardHash || qHash === supersetBoardHash) {
      const isSuperset = qHash === supersetBoardHash;
      if (event.type === "removed") {
        if (isSuperset || qHash === primaryBoardHash) conflictDuringAwait = true;
        return;
      }
      if (event.type === "updated" && event.action.type === "error") {
        conflictDuringAwait = true;
        return;
      }
      if (event.type === "updated" && event.action.type === "success") {
        const nextBoard = event.query.state.data as KanbanBoard | undefined;
        if (boardSnapshotConflicts(nextBoard, isSuperset, expected)) {
          conflictDuringAwait = true;
        }
      }
      return;
    }

    const expectedTask = taskHashToExpected.get(qHash);
    if (!expectedTask) return;
    if (event.type === "removed" || (event.type === "updated" && event.action.type === "error")) {
      conflictDuringAwait = true;
      return;
    }
    if (event.type === "updated" && event.action.type === "success") {
      const nextDetail = event.query.state.data as KanbanTaskDetail | undefined;
      if (!nextDetail?.task || !taskIdentityMatches(expectedTask, nextDetail.task)) {
        conflictDuringAwait = true;
      }
    }
  });

  const hasPostAwaitConflict = (): boolean => {
    if (conflictDuringAwait) {
      refreshLaggingViews();
      return true;
    }

    for (const flag of [false, true]) {
      const bKey = boardKey(scope, boardSlug, flag);
      const before = boardBefore.get(flag)!;
      const curState = qc.getQueryState(bKey);
      const curBoard = qc.getQueryData<KanbanBoard>(bKey);
      const curUpdatedAt = curState?.dataUpdatedAt ?? 0;
      const curErrorAt = curState?.errorUpdatedAt ?? 0;
      if ((flag || flag === archived) && before.existed && !curBoard) {
        refreshLaggingViews();
        return true;
      }
      if (curState?.status === "error" && (curErrorAt > before.errorUpdatedAt || curErrorAt > baselineUpdatedAt)) {
        refreshLaggingViews();
        return true;
      }
      if (curBoard && boardSnapshotConflicts(curBoard, flag, expected)) {
        const boardIsAuthoritative =
          (source === "board" && flag === archived) ||
          !before.existed ||
          curUpdatedAt > before.dataUpdatedAt ||
          isCacheAsFreshAs(curState, baselineUpdatedAt);
        if (boardIsAuthoritative) {
          refreshLaggingViews();
          return true;
        }
      }
    }

    for (const item of expected) {
      const tKey = taskKey(scope, boardSlug, item.id);
      const before = detailBefore.get(item.id)!;
      const curState = qc.getQueryState(tKey);
      const curDetail = qc.getQueryData<KanbanTaskDetail>(tKey);
      const curUpdatedAt = curState?.dataUpdatedAt ?? 0;
      const curErrorAt = curState?.errorUpdatedAt ?? 0;
      if (before.existed && !curDetail) {
        refreshLaggingViews();
        return true;
      }
      if (curState?.status === "error" && (curErrorAt > before.errorUpdatedAt || curErrorAt > baselineUpdatedAt)) {
        refreshLaggingViews();
        return true;
      }
      if (curDetail && !taskIdentityMatches(item, curDetail.task)) {
        const detailIsAuthoritative =
          source === "detail" ||
          !before.existed ||
          curUpdatedAt > before.dataUpdatedAt ||
          isCacheAsFreshAs(curState, baselineUpdatedAt);
        if (detailIsAuthoritative) {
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
  isViewValid?: () => boolean;
  ownership: KanbanBoardOwnership;
  qc: QueryClient;
  scope: string;
  snapshot: BoardOwnershipSnapshot;
}): Promise<PreDeleteVerifyResult> {
  const { archived, expected, isViewValid, ownership, qc, scope, snapshot } = params;
  const isOwnerValid = () =>
    ownership.isMounted() &&
    getBoardEpoch(snapshot.boardSlug) === snapshot.epoch &&
    ownership.isValid(snapshot) &&
    (isViewValid ? isViewValid() : true);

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
    // await 期间本地缓存已被更新为新身份、消失或出错时，保留较新缓存、禁止旧响应覆写并中止整批删除。
    if (watcher.hasPostAwaitConflict()) return { ok: false, reason: "mismatch" };

    reconcileDetailCachesFromBoard(qc, scope, snapshot.boardSlug, freshBoard, archived);

    const freshById = findBoardTasksById(freshBoard);
    const mismatched = expected.filter((item) => !taskIdentityMatches(item, freshById.get(item.id)));
    if (mismatched.length > 0) {
      qc.setQueryData(key, freshBoard);
      const altKey = boardKey(scope, snapshot.boardSlug, !archived);
      const curAlt = qc.getQueryData<KanbanBoard>(altKey);
      if (curAlt && !boardSnapshotConflicts(curAlt, !archived, expected)) {
        void qc.invalidateQueries({ queryKey: altKey });
      }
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
  archived?: boolean;
  expected: TaskIdentity;
  isViewValid?: () => boolean;
  ownership: KanbanBoardOwnership;
  qc: QueryClient;
  scope: string;
  snapshot: BoardOwnershipSnapshot;
}): Promise<PreDeleteVerifyResult> {
  const { archived = false, expected, isViewValid, ownership, qc, scope, snapshot } = params;
  const isOwnerValid = () =>
    ownership.isMounted() &&
    getBoardEpoch(snapshot.boardSlug) === snapshot.epoch &&
    ownership.isValid(snapshot) &&
    (isViewValid ? isViewValid() : true);

  if (!isOwnerValid()) return { ok: false, reason: "stale-owner" };

  const key = taskKey(scope, snapshot.boardSlug, expected.id);
  const watcher = createVerifyCacheWatcher({
    archived,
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
    // await 期间本地 board/detail 缓存已更新为新身份、消失或出错时，保留较新缓存并中止删除。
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
