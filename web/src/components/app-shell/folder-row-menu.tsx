import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ChatDeleteIcon,
  ChatEditIcon,
  CtrlPlusIcon,
  UiPaletteIcon,
  UiSettingsIcon,
} from "@hermes/icons";
import type { SessionFolder } from "@/lib/session-folders";
import { useFloatingSidebarLock } from "./floating-sidebar-context";
import s from "./folder-row-menu.module.css";

export interface FolderRowMenuAnchor {
  folder: SessionFolder;
  x: number;
  y: number;
}

export interface FolderRowMenuProps {
  anchor: FolderRowMenuAnchor | null;
  onClose: () => void;
  onNewChat: (folder: SessionFolder) => void;
  onRename: (folder: SessionFolder) => void;
  onEditAppearance: (folder: SessionFolder) => void;
  onOpenSettings: (folder: SessionFolder) => void;
  onDelete: (folder: SessionFolder) => void;
}

const VIEWPORT_MARGIN = 8;

export function FolderRowMenu({
  anchor,
  onClose,
  onNewChat,
  onRename,
  onEditAppearance,
  onOpenSettings,
  onDelete,
}: FolderRowMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useFloatingSidebarLock("workbench-folder-row-menu", anchor !== null);

  useLayoutEffect(() => {
    if (!anchor) {
      setPos(null);
      return;
    }
    const el = menuRef.current;
    const width = el?.offsetWidth || 200;
    const height = el?.offsetHeight || 220;
    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN);
    const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - height - VIEWPORT_MARGIN);
    setPos({
      left: Math.min(Math.max(VIEWPORT_MARGIN, anchor.x), maxLeft),
      top: Math.min(Math.max(VIEWPORT_MARGIN, anchor.y), maxTop),
    });
  }, [anchor]);

  useEffect(() => {
    if (!anchor) return;
    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [anchor, onClose]);

  if (!anchor || typeof document === "undefined") return null;

  const { folder } = anchor;
  const left = pos?.left ?? anchor.x;
  const top = pos?.top ?? anchor.y;

  return createPortal(
    <div
      ref={menuRef}
      className={s.menu}
      data-testid="workbench-folder-row-menu"
      role="menu"
      aria-label={`文件夹「${folder.name}」操作`}
      style={{ left: `${left}px`, top: `${top}px` }}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        role="menuitem"
        className={s.item}
        onClick={() => {
          onClose();
          onNewChat(folder);
        }}
      >
        <CtrlPlusIcon size={12} aria-hidden="true" />
        <span>在此文件夹新建对话</span>
      </button>
      <button
        type="button"
        role="menuitem"
        className={s.item}
        onClick={() => {
          onClose();
          onRename(folder);
        }}
      >
        <ChatEditIcon size={12} aria-hidden="true" />
        <span>重命名</span>
      </button>
      <button
        type="button"
        role="menuitem"
        className={s.item}
        onClick={() => {
          onClose();
          onEditAppearance(folder);
        }}
      >
        <UiPaletteIcon size={12} aria-hidden="true" />
        <span>更改图标与颜色</span>
      </button>
      <button
        type="button"
        role="menuitem"
        className={s.item}
        onClick={() => {
          onClose();
          onOpenSettings(folder);
        }}
      >
        <UiSettingsIcon size={12} aria-hidden="true" />
        <span>文件夹设置（默认目录）</span>
      </button>
      <div className={s.divider} role="separator" />
      <button
        type="button"
        role="menuitem"
        className={s.item}
        data-tone="danger"
        onClick={() => {
          onClose();
          onDelete(folder);
        }}
      >
        <ChatDeleteIcon size={12} aria-hidden="true" />
        <span>删除文件夹</span>
      </button>
    </div>,
    document.body,
  );
}
