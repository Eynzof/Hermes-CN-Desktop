import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { detectHostOS } from "@/lib/runtime";
import s from "./terminal-context-menu.module.css";

export interface TerminalContextMenuState {
  x: number;
  y: number;
}

export interface TerminalContextMenuProps {
  position: TerminalContextMenuState | null;
  hasSelection: boolean;
  canOpenExternal: boolean;
  onCopy: () => void;
  onCopyAskAssistant?: () => void;
  onPaste: () => void;
  onFind: () => void;
  onClear: () => void;
  onRestartTab: () => void;
  onOpenExternal: () => void;
  onClose: () => void;
}

export function TerminalContextMenu({
  position,
  hasSelection,
  canOpenExternal,
  onCopy,
  onCopyAskAssistant,
  onPaste,
  onFind,
  onClear,
  onRestartTab,
  onOpenExternal,
  onClose,
}: TerminalContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!position) {
      setCoords(null);
      return;
    }
    const menuEl = menuRef.current;
    const width = menuEl?.offsetWidth || 216;
    const height = menuEl?.offsetHeight || 240;
    const maxLeft = Math.max(8, window.innerWidth - width - 8);
    const maxTop = Math.max(8, window.innerHeight - height - 8);
    setCoords({
      left: Math.min(Math.max(8, position.x), maxLeft),
      top: Math.min(Math.max(8, position.y), maxTop),
    });
  }, [position]);

  useEffect(() => {
    if (!position) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (menuRef.current && event.target instanceof Node && menuRef.current.contains(event.target)) {
        return;
      }
      onClose();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    const handleWindowBlur = () => onClose();

    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("blur", handleWindowBlur);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("blur", handleWindowBlur);
    };
  }, [position, onClose]);

  if (!position) return null;

  const isMac = detectHostOS() === "macos";
  const runAndClose = (fn: () => void) => {
    onClose();
    fn();
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="终端操作菜单"
      data-testid="terminal-context-menu"
      className={s.menu}
      style={{
        left: `${coords?.left ?? position.x}px`,
        top: `${coords?.top ?? position.y}px`,
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <button
        type="button"
        role="menuitem"
        className={s.item}
        data-testid="terminal-ctx-copy"
        disabled={!hasSelection}
        onClick={() => runAndClose(onCopy)}
      >
        <span>复制</span>
        <span className={s.shortcut}>{isMac ? "⌘C" : "Ctrl+C"}</span>
      </button>

      {onCopyAskAssistant ? (
        <button
          type="button"
          role="menuitem"
          className={s.item}
          data-testid="terminal-ctx-ask-assistant"
          disabled={!hasSelection}
          onClick={() => runAndClose(onCopyAskAssistant)}
        >
          <span>复制去问助手</span>
        </button>
      ) : null}

      <button
        type="button"
        role="menuitem"
        className={s.item}
        data-testid="terminal-ctx-paste"
        onClick={() => runAndClose(onPaste)}
      >
        <span>粘贴</span>
        <span className={s.shortcut}>{isMac ? "⌘V" : "Ctrl+Shift+V"}</span>
      </button>

      <div className={s.separator} role="separator" />

      <button
        type="button"
        role="menuitem"
        className={s.item}
        data-testid="terminal-ctx-find"
        onClick={() => runAndClose(onFind)}
      >
        <span>查找</span>
        <span className={s.shortcut}>{isMac ? "⌘F" : "Ctrl+F"}</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className={s.item}
        data-testid="terminal-ctx-clear"
        onClick={() => runAndClose(onClear)}
      >
        <span>清屏</span>
        <span className={s.shortcut}>{isMac ? "⌘K" : ""}</span>
      </button>

      <div className={s.separator} role="separator" />

      <button
        type="button"
        role="menuitem"
        className={s.item}
        data-testid="terminal-ctx-restart"
        onClick={() => runAndClose(onRestartTab)}
      >
        <span>重连终端</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className={s.item}
        data-testid="terminal-ctx-external"
        disabled={!canOpenExternal}
        onClick={() => runAndClose(onOpenExternal)}
      >
        <span>在系统终端打开</span>
      </button>
    </div>
  );
}
