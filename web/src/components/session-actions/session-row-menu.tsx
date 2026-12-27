import { useState } from "react";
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
  DocDownloadIcon,
  DocFolderMoveIcon,
} from "@hermes/icons";
import s from "./session-actions.module.css";

export interface SessionMoveTarget {
  id: string;
  name: string;
  /** 主文件夹；没有文件夹的项目不能移入。 */
  path: string;
}

interface MoveToProjectProps {
  targets: SessionMoveTarget[];
  currentProjectId?: string | null;
  disabled?: boolean;
  onMove: (projectId: string) => void;
}

/**
 * 「移到项目」：点开后在同一个菜单里换成项目列表（官方是子菜单）。当前所在的项目
 * 不列；没有文件夹的项目列出来但不能选。
 */
function MoveToProject({ targets, currentProjectId, disabled, onMove }: MoveToProjectProps) {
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
          <Popover.Close asChild key={target.id}>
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
            </button>
          </Popover.Close>
        ))
      )}
    </div>
  );
}

export interface SessionRowMenuProps {
  pinned: boolean;
  disabled?: boolean;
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
  /** 可移入的项目；和 onMoveToProject 一起给才显示「移到项目」。 */
  moveTargets?: SessionMoveTarget[];
  currentProjectId?: string | null;
  onMoveToProject?: (projectId: string) => void;
}

/**
 * Dropdown body for a single session's actions (pin / rename / branch / export /
 * archive / delete). Render it inside a `Popover.Root` whose `Popover.Trigger` is the
 * "⋯" button — shared by the history list and the workbench sidebar. In the
 * history page's archived scope the archive item flips to "取消归档".
 */
export function SessionRowMenu({
  pinned,
  disabled,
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
}: SessionRowMenuProps) {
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
        <Popover.Close asChild>
          <button type="button" onClick={onTogglePin} role="menuitem" disabled={disabled}>
            {pinned ? <ChatPinOffIcon size={12} /> : <ChatPinIcon size={12} />}
            {pinned ? "取消置顶" : "置顶"}
          </button>
        </Popover.Close>
        <Popover.Close asChild>
          <button type="button" onClick={onRename} role="menuitem" disabled={disabled}>
            <ChatEditIcon size={12} /> 重命名
          </button>
        </Popover.Close>
        <Popover.Close asChild>
          <button type="button" onClick={onBranch} role="menuitem" disabled={disabled}>
            <ChatForkIcon size={12} /> 分叉
          </button>
        </Popover.Close>
        {onCopySessionId ? (
          <Popover.Close asChild>
            <button type="button" onClick={onCopySessionId} role="menuitem" disabled={disabled}>
              <ChatCopyIcon size={12} /> 复制会话 ID
            </button>
          </Popover.Close>
        ) : null}
        {moveTargets && onMoveToProject ? (
          <MoveToProject
            targets={moveTargets}
            currentProjectId={currentProjectId}
            disabled={disabled}
            onMove={onMoveToProject}
          />
        ) : null}
        <Popover.Close asChild>
          <button type="button" onClick={onExport} role="menuitem" disabled={disabled}>
            <DocDownloadIcon size={12} /> 导出 JSON
          </button>
        </Popover.Close>
        <Popover.Close asChild>
          {archived ? (
            <button type="button" onClick={onUnarchive} role="menuitem" disabled={disabled}>
              <ChatUnarchiveIcon size={12} /> 取消归档
            </button>
          ) : (
            <button type="button" onClick={onArchive} role="menuitem" disabled={disabled}>
              <ChatArchiveIcon size={12} /> 归档
            </button>
          )}
        </Popover.Close>
        <Popover.Close asChild>
          <button
            type="button"
            onClick={onDelete}
            role="menuitem"
            data-tone="danger"
            disabled={disabled}
          >
            <ChatDeleteIcon size={12} /> 删除
          </button>
        </Popover.Close>
      </Popover.Content>
    </Popover.Portal>
  );
}
