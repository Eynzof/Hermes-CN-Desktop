import { registerEscapeHandler } from "@/lib/shortcut-registry";
import { useEffect, useState, type MouseEvent } from "react";
import { ChatPinIcon, ChatPinOffIcon } from "@hermes/icons";
import {
  readPinnedRailShortcuts,
  subscribeRailNavConfigChanges,
  toggleRailShortcut,
  type RailShortcutId,
} from "@/lib/rail-nav-order";
import s from "./debug-sidebar.module.css";

export function usePinnedRailShortcutSet(): ReadonlySet<RailShortcutId> {
  const [pinned, setPinned] = useState<RailShortcutId[]>(readPinnedRailShortcuts);

  useEffect(
    () =>
      subscribeRailNavConfigChanges(() => {
        setPinned(readPinnedRailShortcuts());
      }),
    [],
  );

  return new Set(pinned);
}

export interface SidebarPinButtonProps {
  shortcutId: RailShortcutId;
  label: string;
  pinned: boolean;
}

export function SidebarPinButton({ shortcutId, label, pinned }: SidebarPinButtonProps) {
  const actionLabel = pinned
    ? `从左侧主栏取消固定「${label}」`
    : `固定「${label}」到左侧主栏`;

  return (
    <button
      type="button"
      className={s.pinBtn}
      data-testid={`sidebar-pin-${shortcutId}`}
      data-pinned={pinned ? "true" : undefined}
      aria-label={actionLabel}
      aria-pressed={pinned}
      title={pinned ? "从左侧主栏取消固定" : "固定到左侧主栏"}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        toggleRailShortcut(shortcutId);
      }}
    >
      {pinned ? (
        <ChatPinOffIcon size={12} aria-hidden="true" />
      ) : (
        <ChatPinIcon size={12} aria-hidden="true" />
      )}
    </button>
  );
}

export interface SidebarPinContextMenuState {
  x: number;
  y: number;
  shortcutId: RailShortcutId;
  label: string;
}

export function useSidebarPinContextMenu() {
  const [menu, setMenu] = useState<SidebarPinContextMenuState | null>(null);

  useEffect(() => {
    if (!menu) return;
    const onPointerDown = () => setMenu(null);
    const unbindEscape = registerEscapeHandler({
      id: "sidebar-pin-context-menu", priority: 90, capture: true, allowInEditable: true,
      overlay: '[data-testid="sidebar-pin-context-menu"]',
      handler: () => { setMenu(null); return true; },
    });
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      unbindEscape();
    };
  }, [menu]);

  const openMenu = (
    shortcutId: RailShortcutId,
    label: string,
    event: MouseEvent,
  ) => {
    event.preventDefault();
    setMenu({ x: event.clientX, y: event.clientY, shortcutId, label });
  };

  const closeMenu = () => setMenu(null);

  return { menu, openMenu, closeMenu };
}

export function SidebarPinContextMenu({
  menu,
  pinnedSet,
  onClose,
}: {
  menu: SidebarPinContextMenuState | null;
  pinnedSet: ReadonlySet<RailShortcutId>;
  onClose: () => void;
}) {
  if (!menu) return null;
  const pinned = pinnedSet.has(menu.shortcutId);
  return (
    <div
      className={s.contextMenu}
      data-testid="sidebar-pin-context-menu"
      role="menu"
      style={{ left: `${menu.x}px`, top: `${menu.y}px` }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        role="menuitem"
        className={s.contextMenuItem}
        onClick={() => {
          toggleRailShortcut(menu.shortcutId);
          onClose();
        }}
      >
        {pinned ? (
          <>
            <ChatPinOffIcon size={12} aria-hidden="true" />
            <span>从左侧主栏取消固定</span>
          </>
        ) : (
          <>
            <ChatPinIcon size={12} aria-hidden="true" />
            <span>固定到左侧主栏</span>
          </>
        )}
      </button>
    </div>
  );
}
