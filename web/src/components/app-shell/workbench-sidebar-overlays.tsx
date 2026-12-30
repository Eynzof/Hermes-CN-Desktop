import type { SessionSummary } from "@hermes/protocol";
import type { SessionFolder } from "@/lib/session-folders";
import { isSessionPinned } from "@/lib/session-ui-state";
import type {
  EffectiveOrganizeSelection,
  OrganizePlan,
} from "@/lib/session-organize";
import {
  SessionBranchErrorModal,
  SessionContextMenu,
  SessionDeleteModal,
  SessionExportErrorModal,
  SessionRenameModal,
  type SessionFolderMoveTarget,
  type UseSessionRowActions,
} from "@/components/session-actions";
import { FolderDeleteModal, FolderModal, type FolderModalResult } from "./folder-modal";
import { FolderRowMenu, type FolderRowMenuAnchor } from "./folder-row-menu";
import { OrganizeSessionsModal } from "./organize-sessions-modal";
import r from "./workbench-session-row.module.css";

export interface SessionContextMenuState {
  session: SessionSummary;
  x: number;
  y: number;
  anchorTop?: number;
}

export type FolderModalState =
  | { mode: "create"; moveSessionAfterCreate?: SessionSummary | null }
  | { mode: "edit"; folder: SessionFolder; advancedOpen?: boolean }
  | null;

export interface WorkbenchFeedbackToast {
  id: number;
  text: string;
  tone: "ok" | "error";
  loading?: boolean;
  actionLabel?: string;
  onAction?: () => void;
}

export interface WorkbenchSidebarOverlaysProps {
  sessionContextMenu: SessionContextMenuState | null;
  ctxSessionBusy: boolean;
  ctxBotChat?: { onHide: () => void; onManage: () => void };
  pinnedSessionIds: ReadonlySet<string>;
  folderTargets: SessionFolderMoveTarget[];
  folderIdOf: (sess: SessionSummary) => string | null;
  rowActions: UseSessionRowActions;
  branchingSessionId: string | null;
  branchError: string;
  onClearBranchError: () => void;
  onBranchSession: (sess: SessionSummary) => void;
  onCopySessionId: (sess: SessionSummary) => void;
  onUnarchiveSession: (session: SessionSummary) => void;
  onMoveSessionToFolder: (sess: SessionSummary, folderId: string | null) => void;
  onCloseSessionContextMenu: () => void;
  folderMenuAnchor: FolderRowMenuAnchor | null;
  onCloseFolderMenu: () => void;
  onNewChatInFolder: (folder: SessionFolder) => void;
  folderModalState: FolderModalState;
  onSetFolderModalState: (next: FolderModalState) => void;
  onSubmitFolderModal: (result: FolderModalResult) => void;
  deletingFolder: SessionFolder | null;
  deletingFolderSessionCount: number;
  onSetDeletingFolder: (folder: SessionFolder | null) => void;
  onConfirmDeleteFolder: () => void;
  organizePlan: OrganizePlan | null;
  allFolders: readonly SessionFolder[];
  onCloseOrganizeModal: () => void;
  onApplyOrganizePlan: (selection: EffectiveOrganizeSelection) => void;
  feedbackToast: WorkbenchFeedbackToast | null;
}

export function WorkbenchSidebarOverlays({
  sessionContextMenu,
  ctxSessionBusy,
  ctxBotChat,
  pinnedSessionIds,
  folderTargets,
  folderIdOf,
  rowActions,
  branchingSessionId,
  branchError,
  onClearBranchError,
  onBranchSession,
  onCopySessionId,
  onUnarchiveSession,
  onMoveSessionToFolder,
  onCloseSessionContextMenu,
  folderMenuAnchor,
  onCloseFolderMenu,
  onNewChatInFolder,
  folderModalState,
  onSetFolderModalState,
  onSubmitFolderModal,
  deletingFolder,
  deletingFolderSessionCount,
  onSetDeletingFolder,
  onConfirmDeleteFolder,
  organizePlan,
  allFolders,
  onCloseOrganizeModal,
  onApplyOrganizePlan,
  feedbackToast,
}: WorkbenchSidebarOverlaysProps) {
  const ctxSession = sessionContextMenu?.session ?? null;

  return (
    <>
      {ctxSession && sessionContextMenu ? (
        <SessionContextMenu
          open
          x={sessionContextMenu.x}
          y={sessionContextMenu.y}
          anchorTop={sessionContextMenu.anchorTop}
          onClose={onCloseSessionContextMenu}
          pinned={isSessionPinned(ctxSession.id, ctxSession.profile, pinnedSessionIds)}
          archived={Boolean(ctxSession.archived)}
          busy={ctxSessionBusy}
          disabled={rowActions.isDeleting || branchingSessionId === ctxSession.id}
          onTogglePin={() => rowActions.togglePin(ctxSession.id, ctxSession.profile)}
          onRename={() => rowActions.startRename(ctxSession)}
          onBranch={() => onBranchSession(ctxSession)}
          onCopySessionId={() => onCopySessionId(ctxSession)}
          onExport={() => void rowActions.handleExport(ctxSession)}
          onArchive={() => rowActions.handleArchive(ctxSession)}
          onUnarchive={
            ctxSession.archived ? () => onUnarchiveSession(ctxSession) : undefined
          }
          onDelete={() => rowActions.openDeleteDialog([ctxSession])}
          folderTargets={folderTargets}
          currentFolderId={folderIdOf(ctxSession)}
          onMoveToFolder={(targetFolderId) =>
            onMoveSessionToFolder(ctxSession, targetFolderId)
          }
          onCreateFolderAndMove={() =>
            onSetFolderModalState({ mode: "create", moveSessionAfterCreate: ctxSession })
          }
          botChat={ctxBotChat}
        />
      ) : null}

      <FolderRowMenu
        anchor={folderMenuAnchor}
        onClose={onCloseFolderMenu}
        onNewChat={onNewChatInFolder}
        onRename={(folder) => onSetFolderModalState({ mode: "edit", folder })}
        onEditAppearance={(folder) => onSetFolderModalState({ mode: "edit", folder })}
        onOpenSettings={(folder) =>
          onSetFolderModalState({ mode: "edit", folder, advancedOpen: true })
        }
        onDelete={(folder) => onSetDeletingFolder(folder)}
      />

      {folderModalState ? (
        <FolderModal
          open
          mode={folderModalState.mode}
          folder={folderModalState.mode === "edit" ? folderModalState.folder : null}
          initialAdvancedOpen={
            folderModalState.mode === "edit" ? Boolean(folderModalState.advancedOpen) : false
          }
          onClose={() => onSetFolderModalState(null)}
          onSubmit={onSubmitFolderModal}
        />
      ) : null}

      <FolderDeleteModal
        folder={deletingFolder}
        sessionCount={deletingFolderSessionCount}
        onClose={() => onSetDeletingFolder(null)}
        onConfirm={onConfirmDeleteFolder}
      />

      {rowActions.renamingSession ? (
        <SessionRenameModal
          value={rowActions.renameValue}
          saving={rowActions.renameSaving}
          error={rowActions.renameError}
          onChange={rowActions.setRenameValue}
          onClose={rowActions.closeRename}
          onSubmit={rowActions.submitRename}
        />
      ) : null}

      {rowActions.deleteTargets ? (
        <SessionDeleteModal
          sessions={rowActions.deleteTargets}
          deleting={rowActions.isDeleting}
          error={rowActions.deleteError}
          onClose={rowActions.closeDeleteDialog}
          onConfirm={rowActions.confirmDelete}
        />
      ) : null}

      {rowActions.exportError ? (
        <SessionExportErrorModal
          error={rowActions.exportError}
          onClose={rowActions.clearExportError}
        />
      ) : null}

      {branchError ? (
        <SessionBranchErrorModal error={branchError} onClose={onClearBranchError} />
      ) : null}

      <OrganizeSessionsModal
        open={Boolean(organizePlan)}
        plan={organizePlan}
        existingFolders={allFolders}
        onClose={onCloseOrganizeModal}
        onApply={onApplyOrganizePlan}
      />

      {feedbackToast ? (
        <div
          key={feedbackToast.id}
          className={r.feedbackToast}
          data-tone={feedbackToast.tone}
          data-loading={feedbackToast.loading ? "true" : undefined}
          data-testid="workbench-feedback-toast"
          role={feedbackToast.tone === "error" ? "alert" : "status"}
          aria-live="polite"
        >
          <span>{feedbackToast.text}</span>
          {feedbackToast.actionLabel && feedbackToast.onAction ? (
            <button
              type="button"
              className={r.feedbackToastAction}
              data-testid="workbench-feedback-toast-action"
              onClick={feedbackToast.onAction}
            >
              {feedbackToast.actionLabel}
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
