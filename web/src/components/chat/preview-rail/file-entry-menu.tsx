import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  ChatCopyIcon,
  ChatMoreIcon,
  DocFileIcon,
  DocFolderIcon,
  DocFolderOpenIcon,
  NavExternalIcon,
} from "@hermes/icons";
import {
  isSafeLocalOpenDefaultPath,
  isSafeLocalRevealPath,
} from "@/lib/markdown-local-path";
import { detectHostOS, runtime } from "@/lib/runtime";
import s from "./file-entry-menu.module.css";

export interface FileBrowserEntry {
  name: string;
  path: string;
  is_dir: boolean;
}

export interface FileEntryMenuState {
  entry: FileBrowserEntry;
  x: number;
  y: number;
}

export interface FileBrowserFeedback {
  tone: "ok" | "error";
  text: string;
}

const VIEWPORT_MARGIN = 8;

export function fileManagerRevealLabel(): string {
  const os = detectHostOS();
  if (os === "macos") return "在访达中显示";
  if (os === "windows") return "在文件资源管理器中显示";
  return "在文件管理器中显示";
}

function localDesktopFsAvailable(): boolean {
  if (typeof window === "undefined") return false;
  if (runtime.isRemote() || runtime.isGatewayWebapp()) return false;
  return Boolean(window.hermesDesktop);
}

export function useFileEntryActions({ workspaceRoot }: { workspaceRoot: string }) {
  const [menu, setMenu] = useState<FileEntryMenuState | null>(null);
  const [feedback, setFeedback] = useState<FileBrowserFeedback | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    setMenu(null);
  }, [workspaceRoot]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const showFeedback = useCallback((next: FileBrowserFeedback, autoClearMs?: number) => {
    setFeedback(next);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (autoClearMs && typeof window !== "undefined") {
      timerRef.current = window.setTimeout(() => setFeedback(null), autoClearMs);
    }
  }, []);

  const closeMenu = useCallback(() => setMenu(null), []);

  const openMenuAt = useCallback((entry: FileBrowserEntry, x: number, y: number) => {
    setMenu({ entry, x, y });
  }, []);

  const canLocalFs = localDesktopFsAvailable();
  const hasOpenBridge = canLocalFs && typeof window.hermesDesktop?.openWorkspacePath === "function";
  const hasRevealBridge = canLocalFs && typeof window.hermesDesktop?.revealInFileManager === "function";

  const canOpenDefaultEntry = useCallback(
    (entry: FileBrowserEntry) =>
      hasOpenBridge && isSafeLocalOpenDefaultPath(entry.path, entry.is_dir),
    [hasOpenBridge],
  );

  const canRevealEntry = useCallback(
    (entry: FileBrowserEntry) => hasRevealBridge && isSafeLocalRevealPath(entry.path),
    [hasRevealBridge],
  );

  const handleOpenDefault = useCallback(
    async (entry: FileBrowserEntry) => {
      closeMenu();
      if (!canOpenDefaultEntry(entry)) return;
      try {
        const res = await window.hermesDesktop?.openWorkspacePath?.({ path: entry.path });
        if (res && res.ok === false) throw new Error(res.body || "无法打开文件");
      } catch (err) {
        showFeedback({
          tone: "error",
          text: `打开失败：${err instanceof Error ? err.message : String(err)}`,
        });
      }
    },
    [canOpenDefaultEntry, closeMenu, showFeedback],
  );

  const handleReveal = useCallback(
    async (entry: FileBrowserEntry) => {
      closeMenu();
      if (!canRevealEntry(entry)) return;
      try {
        await window.hermesDesktop?.revealInFileManager?.(entry.path);
      } catch (err) {
        showFeedback({
          tone: "error",
          text: `定位目录失败：${err instanceof Error ? err.message : String(err)}`,
        });
      }
    },
    [canRevealEntry, closeMenu, showFeedback],
  );

  const handleCopyPath = useCallback(
    async (entry: FileBrowserEntry) => {
      closeMenu();
      try {
        if (!navigator.clipboard?.writeText) throw new Error("当前环境不支持剪贴板写入");
        await navigator.clipboard.writeText(entry.path);
        showFeedback({ tone: "ok", text: `已复制路径：${entry.name}` }, 1800);
      } catch (err) {
        showFeedback({
          tone: "error",
          text: `复制路径失败：${err instanceof Error ? err.message : String(err)}`,
        });
      }
    },
    [closeMenu, showFeedback],
  );

  const handleCopyName = useCallback(
    async (entry: FileBrowserEntry) => {
      closeMenu();
      try {
        if (!navigator.clipboard?.writeText) throw new Error("当前环境不支持剪贴板写入");
        await navigator.clipboard.writeText(entry.name);
        showFeedback({ tone: "ok", text: `已复制文件名：${entry.name}` }, 1800);
      } catch (err) {
        showFeedback({
          tone: "error",
          text: `复制文件名失败：${err instanceof Error ? err.message : String(err)}`,
        });
      }
    },
    [closeMenu, showFeedback],
  );

  return {
    menu,
    feedback,
    canLocalFs,
    canOpenDefaultEntry,
    canRevealEntry,
    openMenuAt,
    closeMenu,
    handleOpenDefault,
    handleReveal,
    handleCopyPath,
    handleCopyName,
  };
}

export function FileBrowserFeedbackBar({ feedback }: { feedback: FileBrowserFeedback | null }) {
  if (!feedback) return null;
  return (
    <div
      className={s.statusBar}
      data-tone={feedback.tone}
      role={feedback.tone === "error" ? "alert" : "status"}
    >
      {feedback.text}
    </div>
  );
}

export function FileBrowserEntryRow({
  entry,
  active,
  menuOpen,
  disabled,
  onClick,
  onOpenMenu,
}: {
  entry: FileBrowserEntry;
  active: boolean;
  menuOpen: boolean;
  disabled?: boolean;
  onClick: () => void;
  onOpenMenu: (entry: FileBrowserEntry, x: number, y: number) => void;
}) {
  const handleContextMenu = (event: ReactMouseEvent<HTMLElement>) => {
    event.preventDefault();
    onOpenMenu(entry, event.clientX, event.clientY);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      onOpenMenu(entry, rect.left + 24, rect.bottom);
    }
  };

  const handleMoreClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    onOpenMenu(entry, rect.left, rect.bottom + 4);
  };

  return (
    <div
      className={s.entryRow}
      data-active={active ? "true" : undefined}
      data-menu-open={menuOpen ? "true" : undefined}
      onContextMenu={handleContextMenu}
    >
      <button
        type="button"
        className={s.entryMain}
        data-active={active ? "true" : undefined}
        disabled={disabled}
        title={entry.path}
        onClick={onClick}
        onKeyDown={handleKeyDown}
      >
        {entry.is_dir ? (
          <DocFolderIcon size={16} className={s.entryIcon} aria-hidden />
        ) : (
          <DocFileIcon size={16} className={s.entryIcon} aria-hidden />
        )}
        <span className={s.entryName}>{entry.name}</span>
      </button>
      <button
        type="button"
        className={s.entryMoreBtn}
        aria-label={`更多操作：${entry.name}`}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        title={`更多操作：${entry.name}`}
        disabled={disabled}
        onClick={handleMoreClick}
      >
        <ChatMoreIcon size={12} aria-hidden />
      </button>
    </div>
  );
}

export function FileEntryContextMenu({
  menu,
  localFsAvailable,
  canOpenDefault,
  canReveal,
  onClose,
  onOpenDefault,
  onReveal,
  onCopyPath,
  onCopyName,
}: {
  menu: FileEntryMenuState | null;
  localFsAvailable: boolean;
  canOpenDefault: boolean;
  canReveal: boolean;
  onClose: () => void;
  onOpenDefault: (entry: FileBrowserEntry) => void;
  onReveal: (entry: FileBrowserEntry) => void;
  onCopyPath: (entry: FileBrowserEntry) => void;
  onCopyName: (entry: FileBrowserEntry) => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!menu) {
      setPos(null);
      return;
    }
    const el = menuRef.current;
    const width = el?.offsetWidth || 216;
    const height = el?.offsetHeight || 160;
    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN);
    const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - height - VIEWPORT_MARGIN);
    setPos({
      left: Math.min(Math.max(VIEWPORT_MARGIN, menu.x), maxLeft),
      top: Math.min(Math.max(VIEWPORT_MARGIN, menu.y), maxTop),
    });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const firstEnabled = menuRef.current?.querySelector<HTMLButtonElement>(
      'button[role="menuitem"]:enabled',
    );
    firstEnabled?.focus();
    const handlePointerDown = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      onClose();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const items = Array.from(
          menuRef.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:enabled') ?? [],
        );
        if (items.length === 0) return;
        event.preventDefault();
        const current = items.findIndex((el) => el === document.activeElement);
        const next =
          event.key === "ArrowDown"
            ? current < 0 || current + 1 >= items.length ? 0 : current + 1
            : current <= 0 ? items.length - 1 : current - 1;
        items[next]?.focus();
      }
    };
    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [menu, onClose]);

  if (!menu || typeof document === "undefined") return null;

  const { entry } = menu;
  const left = pos?.left ?? menu.x;
  const top = pos?.top ?? menu.y;
  const revealLabel = fileManagerRevealLabel();
  const openDisabledHint = !localFsAvailable ? "仅本机" : "安全拦截";
  const openDisabledTitle = !localFsAvailable
    ? "仅本地桌面端可用"
    : "出于安全考虑，目录、可执行目标或异常路径不支持直接打开，请使用文件管理器定位或复制路径";

  return createPortal(
    <div
      ref={menuRef}
      className={s.contextMenu}
      role="menu"
      aria-label={`${entry.name} 操作菜单`}
      data-testid="file-entry-context-menu"
      style={{ left: `${left}px`, top: `${top}px` }}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      <button
        type="button"
        role="menuitem"
        className={s.menuItem}
        disabled={!canOpenDefault}
        title={canOpenDefault ? `用系统默认程序打开 ${entry.name}` : openDisabledTitle}
        onClick={() => onOpenDefault(entry)}
      >
        <NavExternalIcon size={12} aria-hidden />
        <span>用默认程序打开</span>
        {!canOpenDefault ? <span className={s.menuHint}>{openDisabledHint}</span> : null}
      </button>

      <button
        type="button"
        role="menuitem"
        className={s.menuItem}
        disabled={!canReveal}
        title={canReveal ? `${revealLabel}：${entry.path}` : "仅本地桌面端可用"}
        onClick={() => onReveal(entry)}
      >
        <DocFolderOpenIcon size={12} aria-hidden />
        <span>{revealLabel}</span>
        {!canReveal ? <span className={s.menuHint}>{!localFsAvailable ? "仅本机" : "不可用"}</span> : null}
      </button>

      <div className={s.menuSep} role="separator" />

      <button
        type="button"
        role="menuitem"
        className={s.menuItem}
        title={`复制完整路径：${entry.path}`}
        onClick={() => onCopyPath(entry)}
      >
        <ChatCopyIcon size={12} aria-hidden />
        <span>复制路径</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className={s.menuItem}
        title={`复制文件名：${entry.name}`}
        onClick={() => onCopyName(entry)}
      >
        <ChatCopyIcon size={12} aria-hidden />
        <span>复制文件名</span>
      </button>
    </div>,
    document.body,
  );
}
