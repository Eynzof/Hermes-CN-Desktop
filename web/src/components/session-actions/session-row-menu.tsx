import { useState, type ReactNode } from "react";
import { Popover } from "@hermes/shared-ui";
import {
  ChatArchiveIcon,
  ChatCopyIcon,
  ChatDeleteIcon,
  ChatEditIcon,
  ChatForkIcon,
  ChatPinIcon,
  ChatPinOffIcon,
  ChatUnarchiveIcon,
  CtrlChevronLeftIcon,
  CtrlChevronRightIcon,
  CtrlPlusIcon,
  DocDownloadIcon,
  DocFolderMoveIcon,
  NavAgentIcon,
  UiEyeOffIcon,
} from "@hermes/icons";
import type { SessionFolderColor } from "@/lib/session-folders";
import s from "./session-actions.module.css";

export interface SessionMoveTarget {
  id: string;
  name: string;
  /** 主文件夹；没有文件夹的项目不能移入。 */
  path: string;
}

export interface SessionFolderMoveTarget {
  id: string;
  name: string;
  color: SessionFolderColor;
}

const FOLDER_DOT_VARS: Record<SessionFolderColor, string> = {
  neutral: "var(--h-folder-color-neutral)",
  blue: "var(--h-folder-color-blue)",
  green: "var(--h-folder-color-green)",
  amber: "var(--h-folder-color-amber)",
  violet: "var(--h-folder-color-violet)",
  rose: "var(--h-folder-color-rose)",
};

interface MoveToProjectProps {
  targets: SessionMoveTarget[];
  currentProjectId?: string | null;
  disabled?: boolean;
  wrapClose: (node: ReactNode) => ReactNode;
  onMove: (projectId: string) => void;
}

function MoveToProject({
  targets,
  currentProjectId,
  disabled,
  wrapClose,
  onMove,
}: MoveToProjectProps) {
  const [open, setOpen] = useState(false);
  const candidates = targets.filter((target) => target.id !== currentProjectId);
  if (!open) {
    return (
      <button
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <DocFolderMoveIcon size={12} /> 移到项目
        <CtrlChevronRightIcon size={12} className={s.menuTrailing} aria-hidden />
      </button>
    );
  }
  return (
    <div role="group" aria-label="移到项目" className={s.menuGroup}>
      <button type="button" role="menuitem" onClick={() => setOpen(false)}>
        <CtrlChevronLeftIcon size={12} /> 移到项目
      </button>
      {candidates.length === 0 ? (
        <button type="button" role="menuitem" disabled>没有其他项目</button>
      ) : (
        candidates.map((target) => (
          <div key={target.id}>
            {wrapClose(
              <button
                type="button"
                role="menuitem"
                disabled={disabled || !target.path}
                title={target.path || "这个项目还没有文件夹"}
                onClick={() => onMove(target.id)}
              >
                <span className={s.menuIndent} aria-hidden />
                {target.name}
                {target.path ? null : <span className={s.menuHint}>没有文件夹</span>}
              </button>,
            )}
          </div>
        ))
      )}
    </div>
  );
}

interface MoveToFolderProps {
  targets: SessionFolderMoveTarget[];
  currentFolderId?: string | null;
  disabled?: boolean;
  wrapClose: (node: ReactNode) => ReactNode;
  onMoveToFolder: (folderId: string | null) => void;
  onCreateFolderAndMove?: () => void;
}

function MoveToFolder({
  targets,
  currentFolderId,
  disabled,
  wrapClose,
  onMoveToFolder,
  onCreateFolderAndMove,
}: MoveToFolderProps) {
  const [open, setOpen] = useState(false);
  const candidates = targets.filter((target) => target.id !== currentFolderId);

  if (!open) {
    return (
      <button
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <DocFolderMoveIcon size={12} /> 移动到文件夹
        <CtrlChevronRightIcon size={12} className={s.menuTrailing} aria-hidden />
      </button>
    );
  }

  return (
    <div role="group" aria-label="移动到文件夹" className={s.menuGroup}>
      <button type="button" role="menuitem" onClick={() => setOpen(false)}>
        <CtrlChevronLeftIcon size={12} /> 移动到文件夹
      </button>
      {currentFolderId ? (
        wrapClose(
          <button
            type="button"
            role="menuitem"
            disabled={disabled}
            onClick={() => onMoveToFolder(null)}
          >
            <span className={s.menuIndent} aria-hidden />
            移出文件夹
          </button>,
        )
      ) : null}
      {candidates.length === 0 ? (
        <button type="button" role="menuitem" disabled>
          还没有其他文件夹
        </button>
      ) : (
        candidates.map((target) => (
          <div key={target.id}>
            {wrapClose(
              <button
                type="button"
                role="menuitem"
                disabled={disabled}
                onClick={() => onMoveToFolder(target.id)}
              >
                <span
                  className={s.menuFolderDot}
                  style={{ background: FOLDER_DOT_VARS[target.color] }}
                  aria-hidden="true"
                />
                <span className={s.menuFolderName}>{target.name}</span>
              </button>,
            )}
          </div>
        ))
      )}
      {onCreateFolderAndMove ? (
        wrapClose(
          <button
            type="button"
            role="menuitem"
            disabled={disabled}
            onClick={onCreateFolderAndMove}
          >
            <CtrlPlusIcon size={12} aria-hidden="true" />
            新建文件夹并移入
          </button>,
        )
      ) : null}
    </div>
  );
}

export interface SessionRowMenuProps {
  pinned: boolean;
  disabled?: boolean;
  /** When true, only non-destructive metadata actions (folder move, copy ID) remain enabled while running. */
  busy?: boolean;
  /** When true, the row is archived: show "取消归档" wired to onUnarchive. */
  archived?: boolean;
  onTogglePin: () => void;
  onRename: () => void;
  onBranch: () => void;
  /** Copy the session ID to clipboard; shown when provided. */
  onCopySessionId?: () => void;
  onExport: () => void;
  onArchive: () => void;
  /** Restore an archived session. Required when `archived` is true. */
  onUnarchive?: () => void;
  onDelete: () => void;
  /** Legacy project move targets (kept for history page / compatibility). */
  moveTargets?: SessionMoveTarget[];
  currentProjectId?: string | null;
  onMoveToProject?: (projectId: string) => void;
  /** Virtual folder move targets (zero-RPC sidebar grouping). */
  folderTargets?: SessionFolderMoveTarget[];
  currentFolderId?: string | null;
  onMoveToFolder?: (folderId: string | null) => void;
  onCreateFolderAndMove?: () => void;
  /** Present when the row is a Bot canonical chat: hides fork/rename/delete and exposes hide/manage actions. */
  botChat?: {
    onHide: () => void;
    onManage: () => void;
  };
}

export function SessionRowMenuItems({
  pinned,
  disabled,
  busy = false,
  archived,
  onTogglePin,
  onRename,
  onBranch,
  onCopySessionId,
  onExport,
  onArchive,
  onUnarchive,
  onDelete,
  moveTargets,
  currentProjectId,
  onMoveToProject,
  folderTargets,
  currentFolderId,
  onMoveToFolder,
  onCreateFolderAndMove,
  botChat,
  wrapClose,
}: SessionRowMenuProps & { wrapClose: (node: ReactNode) => ReactNode }) {
  const destructiveDisabled = Boolean(disabled || busy);
  return (
    <>
      {wrapClose(
        <button type="button" onClick={onTogglePin} role="menuitem" disabled={disabled}>
          {pinned ? <ChatPinOffIcon size={12} /> : <ChatPinIcon size={12} />}
          {pinned ? "取消固定" : "固定到上方"}
        </button>,
      )}
      {!botChat
        ? wrapClose(
            <button type="button" onClick={onRename} role="menuitem" disabled={destructiveDisabled}>
              <ChatEditIcon size={12} /> 重命名
            </button>,
          )
        : null}
      {!botChat
        ? wrapClose(
            <button type="button" onClick={onBranch} role="menuitem" disabled={destructiveDisabled}>
              <ChatForkIcon size={12} /> 分叉
            </button>,
          )
        : null}
      {onCopySessionId
        ? wrapClose(
            <button type="button" onClick={onCopySessionId} role="menuitem" disabled={disabled}>
              <ChatCopyIcon size={12} /> 复制会话 ID
            </button>,
          )
        : null}
      {folderTargets && onMoveToFolder ? (
        <MoveToFolder
          targets={folderTargets}
          currentFolderId={currentFolderId}
          disabled={disabled}
          wrapClose={wrapClose}
          onMoveToFolder={onMoveToFolder}
          onCreateFolderAndMove={onCreateFolderAndMove}
        />
      ) : moveTargets && onMoveToProject ? (
        <MoveToProject
          targets={moveTargets}
          currentProjectId={currentProjectId}
          disabled={destructiveDisabled}
          wrapClose={wrapClose}
          onMove={onMoveToProject}
        />
      ) : null}
      {wrapClose(
        <button type="button" onClick={onExport} role="menuitem" disabled={destructiveDisabled}>
          <DocDownloadIcon size={12} /> 导出 JSON
        </button>,
      )}
      {botChat ? (
        <>
          {wrapClose(
            <button type="button" onClick={botChat.onManage} role="menuitem" disabled={disabled}>
              <NavAgentIcon size={12} /> 管理智能体
            </button>,
          )}
          {wrapClose(
            <button type="button" onClick={botChat.onHide} role="menuitem" disabled={destructiveDisabled}>
              <UiEyeOffIcon size={12} /> 从列表收起
            </button>,
          )}
        </>
      ) : (
        <>
          {wrapClose(
            archived ? (
              <button type="button" onClick={onUnarchive} role="menuitem" disabled={destructiveDisabled}>
                <ChatUnarchiveIcon size={12} /> 取消归档
              </button>
            ) : (
              <button type="button" onClick={onArchive} role="menuitem" disabled={destructiveDisabled}>
                <ChatArchiveIcon size={12} /> 归档
              </button>
            ),
          )}
          {wrapClose(
            <button
              type="button"
              onClick={onDelete}
              role="menuitem"
              data-tone="danger"
              disabled={destructiveDisabled}
            >
              <ChatDeleteIcon size={12} /> 删除
            </button>,
          )}
        </>
      )}
    </>
  );
}

/**
 * Dropdown body for a single session's actions rendered inside a `Popover.Root`
 * (used by the history list).
 */
export function SessionRowMenu(props: SessionRowMenuProps) {
  return (
    <Popover.Portal>
      <Popover.Content
        className={s.rowMenu}
        align="end"
        side="bottom"
        sideOffset={4}
        role="menu"
        onClick={(event) => event.stopPropagation()}
      >
        <SessionRowMenuItems
          {...props}
          wrapClose={(node) => <Popover.Close asChild>{node}</Popover.Close>}
        />
      </Popover.Content>
    </Popover.Portal>
  );
}
