import { useCallback, useState } from "react";
import type { SessionSummary } from "@hermes/protocol";
import { exportSessionJson } from "@/lib/session-export";
import { classifyOperationError, formatOperationError } from "@/lib/error-normalizer";
import { renameSession, type RenameDeps } from "@/lib/session-rename";
import { togglePinnedSession, unpinScopedSessions } from "@/lib/session-ui-state";
import {
  captureConnectionFence,
  isConnectionFenceValid,
  type BackendConnectionFence,
} from "@/lib/connection-fence";
import { scopedSessionKey } from "@/lib/session-key";
import {
  describeDeleteFailure,
  describeSessionMutationError,
  type DeleteOutcome,
  type SessionRef,
} from "@/lib/session-mutations";

export interface UseSessionRowActionsOptions {
  /** Delete sessions and resolve with the ids that actually succeeded. */
  /** 连档案一起给：同一个 id 可能在几个档案里（导入备份），删的是列表里这一行。 */
  deleteSessions: (targets: SessionRef[]) => Promise<DeleteOutcome | undefined>;
  /** True while a delete request is in flight (disables menu/confirm buttons). */
  isDeleting: boolean;
  /** Gateway rename deps, typically destructured from `useGateway()`. */
  setSessionTitle: RenameDeps["setSessionTitle"];
  resumeSession: RenameDeps["resumeSession"];
  /** Keep the row owner through the sidebar undo countdown. */
  archive: (session: SessionSummary) => void;
  profile?: string | null;
  /** Side effect after a successful delete (e.g. clear active session / route). */
  onDeleted?: (succeededIds: string[]) => void;
  /** Profile-scoped variant of onDeleted (prevents clearing another profile's colliding active session). */
  onDeletedTargets?: (succeededTargets: ReadonlyArray<{ id: string; profile?: string }>) => void;
}

export interface UseSessionRowActions {
  // menu
  openMenuId: string | null;
  setOpenMenuId: (id: string | null) => void;
  /** True while a delete request is in flight (mirrors the injected option). */
  isDeleting: boolean;
  // pin (state itself lives in the caller via subscribeSessionUiStateChanges)
  togglePin: (sessionId: string, ownerProfile?: string | null) => void;
  // rename
  renamingSession: SessionSummary | null;
  renameValue: string;
  renameError: string;
  renameSaving: boolean;
  startRename: (session: SessionSummary) => void;
  closeRename: () => void;
  setRenameValue: (next: string) => void;
  submitRename: () => Promise<void>;
  // archive
  handleArchive: (session: SessionSummary) => void;
  exportError: string;
  clearExportError: () => void;
  handleExport: (session: SessionSummary) => Promise<void>;
  // delete (array form works for single or many)
  deleteTargets: SessionSummary[] | null;
  /** 删除失败的原因；对话框保持打开，显示在按钮上方。 */
  deleteError: string | null;
  openDeleteDialog: (targets: SessionSummary[]) => void;
  closeDeleteDialog: () => void;
  confirmDelete: () => Promise<void>;
}

/**
 * State machine for a single session's row actions (pin / rename / export /
 * archive / delete) backing the shared `SessionRowMenu` + action modals.
 *
 * Deliberately excludes bulk-delete selection mode — that stays in the history
 * page. Pin state is not owned here: callers already track pinned ids via
 * `subscribeSessionUiStateChanges`, so `togglePin` only flips persistence and
 * lets the caller's subscription refresh.
 */
export function useSessionRowActions({
  deleteSessions,
  isDeleting,
  setSessionTitle,
  resumeSession,
  archive,
  profile,
  onDeleted,
  onDeletedTargets,
}: UseSessionRowActionsOptions): UseSessionRowActions {
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [renamingSession, setRenamingSession] = useState<SessionSummary | null>(null);
  const [renameValue, setRenameValueState] = useState("");
  const [renameError, setRenameError] = useState("");
  const [renameSaving, setRenameSaving] = useState(false);
  const [deleteTargets, setDeleteTargets] = useState<SessionSummary[] | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [exportError, setExportError] = useState("");

  const togglePin = useCallback(
    (sessionId: string, ownerProfile?: string | null) => {
      togglePinnedSession(sessionId, ownerProfile ?? profile);
    },
    [profile],
  );

  // Editing the field clears any prior error, mirroring history's onChange.
  const setRenameValue = useCallback((next: string) => {
    setRenameValueState(next);
    setRenameError("");
  }, []);

  const startRename = useCallback((session: SessionSummary) => {
    setOpenMenuId(null);
    setRenamingSession(session);
    setRenameValueState(
      (session.title || session.preview || session.id).replace(/\s+/g, " ").trim(),
    );
    setRenameError("");
  }, []);

  const closeRename = useCallback(() => {
    setRenamingSession(null);
    setRenameValueState("");
    setRenameError("");
  }, []);

  const submitRename = useCallback(async () => {
    const session = renamingSession;
    if (!session) return;
    const title = renameValue.trim();
    if (!title) {
      setRenameError("请输入对话名称");
      return;
    }
    const fence = captureConnectionFence();
    if (!isConnectionFenceValid(fence, { checkAttachmentGen: true })) {
      setRenameError("连接环境正在切换，请稍后再试");
      return;
    }
    setRenameSaving(true);
    setRenameError("");
    try {
      await renameSession(session.id, title, { setSessionTitle, resumeSession }, session.profile ?? profile);
      if (!isConnectionFenceValid(fence, { checkAttachmentGen: true })) {
        setRenamingSession(null);
        setRenameValue("");
        setRenameError("");
        return;
      }
      closeRename();
    } catch (error) {
      if (!isConnectionFenceValid(fence, { checkAttachmentGen: true })) {
        setRenamingSession(null);
        setRenameValue("");
        setRenameError("");
        return;
      }
      setRenameError(formatOperationError(error, "重命名对话"));
    } finally {
      setRenameSaving(false);
    }
  }, [closeRename, profile, renameValue, renamingSession, resumeSession, setSessionTitle]);

  const handleArchive = useCallback(
    (session: SessionSummary) => {
      setOpenMenuId(null);
      archive(session);
    },
    [archive],
  );

  const clearExportError = useCallback(() => setExportError(""), []);

  const handleExport = useCallback(
    async (session: SessionSummary) => {
      setOpenMenuId(null);
      setExportError("");
      try {
        await exportSessionJson(session.id, session.profile ?? profile);
      } catch (error) {
        setExportError(
          classifyOperationError(error, { domain: "operation", action: "导出对话" }).title,
        );
      }
    },
    [profile],
  );

  const openDeleteDialog = useCallback(
    (targets: SessionSummary[]) => {
      const uniqueTargets = Array.from(
        new Map(
          targets.map((session) => [
            scopedSessionKey({ id: session.id, profile: session.profile ?? profile }),
            session,
          ]),
        ).values(),
      );
      if (uniqueTargets.length === 0) return;
      setOpenMenuId(null);
      setDeleteError(null);
      setDeleteTargets(uniqueTargets);
    },
    [profile],
  );

  const closeDeleteDialog = useCallback(() => {
    if (isDeleting) return;
    setDeleteTargets(null);
    setDeleteError(null);
  }, [isDeleting]);

  const confirmDelete = useCallback(async () => {
    if (!deleteTargets?.length) return;
    const fence = captureConnectionFence();
    if (!isConnectionFenceValid(fence, { checkAttachmentGen: true })) {
      setDeleteError("连接环境正在切换，已取消删除");
      return;
    }
    const targets = deleteTargets.map((session) => ({ id: session.id, profile: session.profile ?? profile }));
    let result: (DeleteOutcome & {
      fence?: BackendConnectionFence;
      succeededTargets?: ReadonlyArray<{ id: string; profile?: string; key?: string }>;
      failed?: Array<{ id: string; profile?: string; key?: string; error: string }>;
    }) | undefined;
    try {
      result = await deleteSessions(targets);
    } catch (error) {
      if (!isConnectionFenceValid(fence, { checkAttachmentGen: true })) {
        setDeleteError(null);
        setDeleteTargets(null);
        return;
      }
      setDeleteError(`删除失败：${describeSessionMutationError(error)}`);
      return;
    }
    // Drop late settlement callbacks after a host/backend switch so we never
    // unpin or clear active state belonging to the replacement backend.
    if (
      !isConnectionFenceValid(fence, { checkAttachmentGen: true }) ||
      (result?.fence && !isConnectionFenceValid(result.fence, { checkAttachmentGen: true }))
    ) {
      setDeleteError(null);
      setDeleteTargets(null);
      return;
    }
    const succeededIds = result?.succeededIds ?? [];
    const succeededTargets =
      result?.succeededTargets ??
      deleteTargets
        .filter((s) => succeededIds.includes(s.id))
        .map((s) => ({ id: s.id, profile: s.profile ?? profile ?? undefined }));
    if (succeededIds.length > 0 || succeededTargets.length > 0) {
      unpinScopedSessions(succeededTargets);
      onDeleted?.(succeededIds);
      onDeletedTargets?.(succeededTargets);
    }
    const failure = result ? describeDeleteFailure(result) : null;
    if (failure && result?.failed?.length) {
      // 失败的对话留在对话框里，原因写清楚，用户可以直接重试或取消。
      const hasScopedFail = result.failed.some((item) => item.key || item.profile !== undefined);
      if (hasScopedFail) {
        const failedKeys = new Set(
          result.failed.map(
            (item) => item.key ?? scopedSessionKey({ id: item.id, profile: item.profile }),
          ),
        );
        setDeleteTargets(
          deleteTargets.filter((session) =>
            failedKeys.has(scopedSessionKey({ id: session.id, profile: session.profile ?? profile })),
          ),
        );
      } else {
        const failedIds = new Set(result.failed.map((item) => item.id));
        setDeleteTargets(deleteTargets.filter((session) => failedIds.has(session.id)));
      }
      setDeleteError(failure);
      return;
    }
    setDeleteError(null);
    setDeleteTargets(null);
  }, [deleteSessions, deleteTargets, onDeleted, onDeletedTargets, profile]);

  return {
    openMenuId,
    setOpenMenuId,
    isDeleting,
    togglePin,
    renamingSession,
    renameValue,
    renameError,
    renameSaving,
    startRename,
    closeRename,
    setRenameValue,
    submitRename,
    handleArchive,
    exportError,
    clearExportError,
    handleExport,
    deleteTargets,
    deleteError,
    openDeleteDialog,
    closeDeleteDialog,
    confirmDelete,
  };
}
