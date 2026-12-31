import { registerEscapeHandler } from "@/lib/shortcut-registry";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  SessionRowMenuItems,
  type SessionRowMenuProps,
} from "./session-row-menu";
import s from "./session-actions.module.css";

export interface SessionContextMenuProps extends SessionRowMenuProps {
  open: boolean;
  x: number;
  y: number;
  /** Optional trigger button top coordinate; when set and below-space is tight, flips menu above trigger. */
  anchorTop?: number;
  onClose: () => void;
}

const VIEWPORT_MARGIN = 8;

/**
 * Cursor-anchored right-click context menu for workbench session rows.
 * Automatically clamps to the viewport, closes on outside click or Escape.
 */
export function SessionContextMenu({
  open,
  x,
  y,
  anchorTop,
  onClose,
  ...menuProps
}: SessionContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const el = menuRef.current;
    const width = el?.offsetWidth || 200;
    const height = el?.offsetHeight || 280;
    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN);
    const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - height - VIEWPORT_MARGIN);
    const left = Math.min(Math.max(VIEWPORT_MARGIN, x), maxLeft);
    const top =
      anchorTop !== undefined && y + height > window.innerHeight - VIEWPORT_MARGIN
        ? Math.max(VIEWPORT_MARGIN, anchorTop - height - 4)
        : Math.min(Math.max(VIEWPORT_MARGIN, y), maxTop);
    setPos({ left, top });
  }, [anchorTop, open, x, y]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      const targetEl =
        event.target instanceof Element
          ? event.target
          : (event.target as Node | null)?.parentElement ?? null;
      if (targetEl?.closest('button[data-more-action="true"][data-state="open"]')) {
        return;
      }
      onClose();
    };
    const unbindEscape = registerEscapeHandler({
      id: "workbench-session-context-menu", priority: 90, capture: true, allowInEditable: true,
      overlay: '[data-testid="workbench-session-context-menu"]',
      handler: () => { onClose(); return true; },
    });
    window.addEventListener("pointerdown", handlePointerDown, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      unbindEscape();
    };
  }, [onClose, open]);

  if (!open || typeof document === "undefined") return null;

  const left = pos?.left ?? x;
  const top = pos?.top ?? y;

  return createPortal(
    <div
      ref={menuRef}
      className={s.contextMenu}
      data-testid="workbench-session-context-menu"
      role="menu"
      style={{ left: `${left}px`, top: `${top}px` }}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      <SessionRowMenuItems
        {...menuProps}
        onTogglePin={() => {
          onClose();
          menuProps.onTogglePin();
        }}
        onRename={() => {
          onClose();
          menuProps.onRename();
        }}
        onBranch={() => {
          onClose();
          menuProps.onBranch();
        }}
        onCopySessionId={
          menuProps.onCopySessionId
            ? () => {
                onClose();
                menuProps.onCopySessionId?.();
              }
            : undefined
        }
        onExport={() => {
          onClose();
          menuProps.onExport();
        }}
        onArchive={() => {
          onClose();
          menuProps.onArchive();
        }}
        onUnarchive={
          menuProps.onUnarchive
            ? () => {
                onClose();
                menuProps.onUnarchive?.();
              }
            : undefined
        }
        onDelete={() => {
          onClose();
          menuProps.onDelete();
        }}
        onMoveToFolder={
          menuProps.onMoveToFolder
            ? (folderId) => {
                onClose();
                menuProps.onMoveToFolder?.(folderId);
              }
            : undefined
        }
        onCreateFolderAndMove={
          menuProps.onCreateFolderAndMove
            ? () => {
                onClose();
                menuProps.onCreateFolderAndMove?.();
              }
            : undefined
        }
        botChat={
          menuProps.botChat
            ? {
                onHide: () => {
                  onClose();
                  menuProps.botChat?.onHide();
                },
                onManage: () => {
                  onClose();
                  menuProps.botChat?.onManage();
                },
              }
            : undefined
        }
        wrapClose={(node) => node}
      />
    </div>,
    document.body,
  );
}
