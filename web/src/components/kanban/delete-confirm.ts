import type { ConfirmDialogSpec } from "@/components/ui/confirm-dialog";
import { atom } from "@/lib/kanban/store";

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
