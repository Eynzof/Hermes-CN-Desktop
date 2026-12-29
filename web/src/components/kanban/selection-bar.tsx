import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CtrlCloseIcon } from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import {
  boardKeyPrefix,
  boardsKey,
  bulkTasks,
  deleteTask,
  fetchProfiles,
  getBoardEpoch,
  patchTask,
  profilesKey,
  useKanbanScope,
} from "@/lib/kanban/api";
import { errText, isLockedTarget } from "@/lib/kanban/format";
import { useAtomValue } from "@/lib/kanban/store";
import { columnLabel, K } from "@/lib/kanban/text";
import { kanbanNotify } from "@/lib/kanban/toast";
import { columnTone, type KanbanTask } from "@/lib/kanban/types";
import { useConfirm } from "@/lib/use-confirm";
import type { BoardOwnershipSnapshot, KanbanBoardOwnership } from "./board-ownership";
import {
  $pendingTaskDeletes,
  bulkTaskDeleteConfirmSpec,
  captureTaskIdentity,
  isTaskDeleteLocked,
  releaseTaskDeleteLocks,
  taskDeleteLockKey,
  tryAcquireTaskDeleteLocks,
  verifyBoardTasksBeforeDelete,
} from "./delete-confirm";
import { askCompletionNote, planBulkCompletion } from "./hooks";
import { Avatar, Dot, Menu, MenuItem, MenuSeparator } from "./primitives";
import s from "./kanban.module.css";

/**
 * 选中卡片后浮在底部的批量操作：移动 / 分配 / 归档 / 删除。走 POST /tasks/bulk，
 * 逐个应用、报告部分失败，失败的卡片保持选中。
 */
export function SelectionBar({
  archived = false,
  columns,
  onClear,
  onDeletedIds,
  onDone,
  ownership,
  selected,
  tasks,
}: {
  archived?: boolean;
  columns: string[];
  onClear: () => void;
  onDeletedIds?: (ids: string[], snapshot: BoardOwnershipSnapshot) => void;
  onDone: (failed: string[], snapshot?: BoardOwnershipSnapshot) => void;
  ownership: KanbanBoardOwnership;
  selected: ReadonlySet<string>;
  /** 看板上的卡片，批量完成时看哪些已有结果。 */
  tasks: ReadonlyMap<string, KanbanTask>;
}) {
  const qc = useQueryClient();
  const scope = useKanbanScope();
  const { confirm } = useConfirm();
  const { data: roster } = useQuery({ queryKey: profilesKey(scope), queryFn: fetchProfiles, staleTime: 60_000 });
  const pendingTaskDeletes = useAtomValue($pendingTaskDeletes);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const confirmingDeleteRef = useRef(false);
  const archivedViewGenRef = useRef(0);
  const prevArchivedRef = useRef(archived);
  if (prevArchivedRef.current !== archived) {
    prevArchivedRef.current = archived;
    archivedViewGenRef.current += 1;
  }
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const finish = (
    failed: Array<{ error?: string; id: string }>,
    totalCount = selected.size,
    snapshot?: BoardOwnershipSnapshot,
  ) => {
    if (snapshot && (getBoardEpoch(snapshot.boardSlug) !== snapshot.epoch || !ownership.isValid(snapshot))) {
      return;
    }
    void qc.invalidateQueries({ queryKey: boardKeyPrefix(scope) });
    void qc.invalidateQueries({ queryKey: boardsKey(scope) });
    if (failed.length > 0) {
      kanbanNotify({
        kind: failed.length === totalCount ? "error" : "warning",
        message: K.bulkFailed(failed.length, totalCount, failed[0].error ?? K.refused),
      });
    }
    onDone(failed.map((f) => f.id), snapshot);
  };

  const bulk = useMutation({
    mutationFn: ({
      ids,
      patch,
      snapshot,
    }: {
      ids: string[];
      patch: Record<string, unknown>;
      snapshot: BoardOwnershipSnapshot;
    }) => bulkTasks(ids, patch, snapshot.boardSlug).then((data) => ({ data, total: ids.length, snapshot })),
    onError: (err) => kanbanNotify({ kind: "error", message: errText(err) }),
    onSuccess: ({ data, total, snapshot }) => finish(data.results.filter((r) => !r.ok), total, snapshot),
  });

  // 批量完成：已有结果的逐张带回原结果，缺结果的才用这次填的说明（见 planBulkCompletion）。
  const bulkComplete = useMutation({
    mutationFn: async ({
      note,
      plan,
      snapshot,
      total,
    }: {
      note: string | undefined;
      plan: ReturnType<typeof planBulkCompletion>;
      snapshot: BoardOwnershipSnapshot;
      total: number;
    }) => {
      const failed: Array<{ error?: string; id: string }> = [];
      const collect = async (ids: string[], patch: Record<string, unknown>) => {
        if (ids.length === 0) return;
        try {
          const data = await bulkTasks(ids, patch, snapshot.boardSlug);
          failed.push(...data.results.filter((r) => !r.ok));
        } catch (err) {
          failed.push(...ids.map((id) => ({ error: errText(err), id })));
        }
      };
      await Promise.all([
        ...plan.keep.map(async ({ id, result }) => {
          try {
            await patchTask(id, { result, status: "done" }, snapshot.boardSlug);
          } catch (err) {
            failed.push({ error: errText(err), id });
          }
        }),
        collect(plan.plain, { status: "done" }),
        note === undefined ? Promise.resolve() : collect(plan.missing, { result: note, status: "done" }),
      ]);
      return { failed, total, snapshot };
    },
    onSuccess: ({ failed, total, snapshot }) => finish(failed, total, snapshot),
  });

  // 内核没有批量删除，逐个按显式 boardSlug 删，部分失败同样处理。
  const bulkDelete = useMutation({
    mutationFn: async ({
      ids,
      snapshot,
    }: {
      ids: string[];
      snapshot: BoardOwnershipSnapshot;
      locks: string[];
    }) => {
      const settled = await Promise.allSettled(ids.map((id) => deleteTask(id, snapshot.boardSlug)));
      const failed = ids.flatMap((id, i) => {
        const result = settled[i];
        return result.status === "rejected" ? [{ error: errText(result.reason), id }] : [];
      });
      const failedSet = new Set(failed.map((entry) => entry.id));
      const deletedIds = ids.filter((id) => !failedSet.has(id));
      return { failed, deletedIds, total: ids.length, snapshot };
    },
    onSuccess: ({ failed, deletedIds, total, snapshot }) => {
      if (getBoardEpoch(snapshot.boardSlug) !== snapshot.epoch || !ownership.isValid(snapshot)) {
        return;
      }
      if (deletedIds.length > 0) onDeletedIds?.(deletedIds, snapshot);
      finish(failed, total, snapshot);
    },
    onSettled: (_data, _err, vars) => {
      releaseTaskDeleteLocks(vars.locks);
    },
  });

  const boardSlug = ownership.boardSlug;
  const hasLockedSelection =
    Boolean(boardSlug) &&
    [...selected].some((id) => pendingTaskDeletes.has(taskDeleteLockKey(boardSlug, id)));
  const busy = bulk.isPending || bulkDelete.isPending || bulkComplete.isPending || confirmingDelete;
  const deleteBusy = busy || hasLockedSelection;

  const runBulkPatch = (patch: Record<string, unknown>) => {
    if (busy || selected.size === 0) return;
    const ids = [...selected];
    if (!ids.every((id) => tasks.has(id))) return;
    const snapshot = ownership.capture();
    if (!snapshot) {
      kanbanNotify({ kind: "error", message: "无法确认当前看板归属，操作已取消。" });
      return;
    }
    bulk.mutate({ ids, patch, snapshot });
  };

  const moveSelected = async (status: string) => {
    if (status !== "done") {
      runBulkPatch({ status });
      return;
    }
    const ids = [...selected];
    if (ids.length === 0 || !ids.every((id) => tasks.has(id))) return;
    const snapshot = ownership.capture();
    if (!snapshot) {
      kanbanNotify({ kind: "error", message: "无法确认当前看板归属，操作已取消。" });
      return;
    }
    const plan = planBulkCompletion(selected, tasks);
    let note: string | undefined;
    if (plan.missing.length > 0) {
      const answer = await askCompletionNote(plan.missing.length);
      if (answer === null || !mountedRef.current || !ownership.isValid(snapshot)) return;
      note = answer;
    }
    bulkComplete.mutate({ note, plan, snapshot, total: ids.length });
  };

  const requestBulkDelete = async () => {
    if (deleteBusy || confirmingDeleteRef.current || selected.size === 0) return;
    const ids = [...selected];
    if (!ids.every((id) => tasks.has(id))) return;
    const snapshot = ownership.capture();
    if (!snapshot) {
      kanbanNotify({ kind: "error", message: "无法确认当前看板归属，已取消删除。" });
      return;
    }
    if (ids.some((id) => isTaskDeleteLocked(snapshot.boardSlug, id))) return;
    const expected = ids.map((id) => captureTaskIdentity(tasks.get(id)!));
    const confirmedArchived = archived;
    const confirmedArchivedGen = archivedViewGenRef.current;
    const isViewValid = () => archivedViewGenRef.current === confirmedArchivedGen;
    const runningCount = ids.filter((id) => tasks.get(id)?.status === "running").length;
    confirmingDeleteRef.current = true;
    setConfirmingDelete(true);
    try {
      const ok = await confirm(bulkTaskDeleteConfirmSpec(ids.length, runningCount));
      if (!ok || !mountedRef.current || !ownership.isMounted()) return;
      if (!isViewValid()) {
        kanbanNotify({ kind: "info", message: "当前视图已切换，已取消删除。" });
        return;
      }
      const verified = await verifyBoardTasksBeforeDelete({
        archived: confirmedArchived,
        expected,
        isViewValid,
        ownership,
        qc,
        scope,
        snapshot,
      });
      if (!mountedRef.current) return;
      if (!verified.ok) {
        if (verified.reason === "stale-owner") {
          kanbanNotify({ kind: "info", message: "当前看板状态已变化，已取消删除。" });
        } else if (verified.reason === "mismatch") {
          kanbanNotify({ kind: "info", message: "任务内容已更新，已取消删除，请重新确认。" });
        } else {
          kanbanNotify({ kind: "error", message: `核验待删任务失败，已取消删除：${errText(verified.error)}` });
        }
        return;
      }
      const locks = tryAcquireTaskDeleteLocks(snapshot.boardSlug, ids);
      if (!locks) return;
      bulkDelete.mutate({ ids, snapshot, locks });
    } finally {
      confirmingDeleteRef.current = false;
      if (mountedRef.current) setConfirmingDelete(false);
    }
  };

  return (
    <div className={s.selectionBarWrap}>
      <div className={s.selectionBar} role="toolbar" aria-label="批量操作">
        <span className={s.selectionCount}>{K.nSelected(selected.size)}</span>
        <Menu
          align="center"
          label={K.moveToShort}
          trigger={
            <Button size="xs" variant="ghost" disabled={busy}>
              {K.moveToShort}
            </Button>
          }
        >
          {columns
            .filter((name) => !isLockedTarget(name))
            .map((name) => (
              <MenuItem key={name} onSelect={() => void moveSelected(name)}>
                <Dot tone={columnTone(name)} size={8} />
                {columnLabel(name)}
              </MenuItem>
            ))}
        </Menu>
        <Menu
          align="center"
          label={K.assign}
          trigger={
            <Button size="xs" variant="ghost" disabled={busy}>
              {K.assign}
            </Button>
          }
        >
          {(roster?.profiles ?? []).map((profile) => (
            <MenuItem key={profile.name} onSelect={() => runBulkPatch({ assignee: profile.name, reclaim_first: true })}>
              <Avatar name={profile.name} size={16} />
              {profile.name}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem onSelect={() => runBulkPatch({ assignee: "", reclaim_first: true })}>{K.unassignAction}</MenuItem>
        </Menu>
        <Button size="xs" variant="ghost" disabled={busy} onClick={() => runBulkPatch({ archive: true })}>
          {K.archive}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          tone="danger"
          disabled={deleteBusy}
          loading={bulkDelete.isPending || hasLockedSelection}
          onClick={() => void requestBulkDelete()}
        >
          {bulkDelete.isPending || hasLockedSelection ? "删除中…" : K.delete}
        </Button>
        <button
          type="button"
          className={s.iconButton}
          aria-label={K.clearSelection}
          title={K.clearSelection}
          disabled={deleteBusy}
          onClick={onClear}
        >
          <CtrlCloseIcon size={12} />
        </button>
      </div>
    </div>
  );
}
