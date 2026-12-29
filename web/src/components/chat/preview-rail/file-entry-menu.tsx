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
import { useQueryClient } from "@tanstack/react-query";
import {
  ChatCopyIcon,
  ChatDeleteIcon,
  ChatMoreIcon,
  DocFileIcon,
  DocFolderIcon,
  DocFolderOpenIcon,
  NavExternalIcon,
} from "@hermes/icons";
import { MutationOkResponse } from "@hermes/protocol";
import { parentDir } from "@/lib/preview-rail";
import { detectHostOS, runtime } from "@/lib/runtime";
import { deleteJSON } from "@/lib/transport";
import { useConfirm } from "@/lib/use-confirm";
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

function normalizeComparePath(value: string): string {
  const unified = value.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  return unified || "/";
}

/**
 * Verify that `entryPath` is strictly nested inside `workspaceRoot` (never the
 * root itself and never carrying `..` traversal segments).
 */
export function isEntryStrictlyInsideWorkspace(entryPath: string, workspaceRoot: string): boolean {
  const root = normalizeComparePath(workspaceRoot);
  const target = normalizeComparePath(entryPath);
  if (!root || !target || target === root) return false;
  if (target.split("/").some((segment) => segment === "..")) return false;
  if (root === "/") return target.startsWith("/") && target.length > 1;
  return target.startsWith(`${root}/`);
}

function isSameOrDescendantPath(candidate: string | null, ancestor: string): boolean {
  if (!candidate) return false;
  const target = normalizeComparePath(candidate);
  const base = normalizeComparePath(ancestor);
  return target === base || target.startsWith(`${base}/`);
}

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

export function useFileEntryActions({
  workspaceRoot,
  filePath,
  onSelectFile,
  onRefreshList,
}: {
  workspaceRoot: string;
  filePath: string | null;
  onSelectFile: (path: string | null) => void;
  onRefreshList?: () => unknown;
}) {
  const queryClient = useQueryClient();
  const { confirm } = useConfirm();
  const [menu, setMenu] = useState<FileEntryMenuState | null>(null);
  const [feedback, setFeedback] = useState<FileBrowserFeedback | null>(null);
  const [deletingPath, setDeletingPath] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);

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
  const canOpenDefault = canLocalFs && typeof window.hermesDesktop?.openWorkspacePath === "function";
  const canReveal =
    canLocalFs &&
    (typeof window.hermesDesktop?.revealInFileManager === "function" ||
      typeof window.hermesDesktop?.openWorkspacePath === "function");

  const canDeleteEntry = useCallback(
    (entry: FileBrowserEntry) =>
      canLocalFs && isEntryStrictlyInsideWorkspace(entry.path, workspaceRoot),
    [canLocalFs, workspaceRoot],
  );

  const handleOpenDefault = useCallback(
    async (entry: FileBrowserEntry) => {
      closeMenu();
      if (!canOpenDefault) return;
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
    [canOpenDefault, closeMenu, showFeedback],
  );

  const handleReveal = useCallback(
    async (entry: FileBrowserEntry) => {
      closeMenu();
      if (!canReveal) return;
      try {
        if (typeof window.hermesDesktop?.revealInFileManager === "function") {
          await window.hermesDesktop.revealInFileManager(entry.path);
          return;
        }
        const folder = entry.is_dir ? entry.path : parentDir(entry.path) ?? workspaceRoot;
        const res = await window.hermesDesktop?.openWorkspacePath?.({ path: folder });
        if (res && res.ok === false) throw new Error(res.body || "无法打开所在目录");
      } catch (err) {
        showFeedback({
          tone: "error",
          text: `定位目录失败：${err instanceof Error ? err.message : String(err)}`,
        });
      }
    },
    [canReveal, closeMenu, showFeedback, workspaceRoot],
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

  const handleDelete = useCallback(
    async (entry: FileBrowserEntry) => {
      closeMenu();
      if (!canDeleteEntry(entry) || deletingPath) return;

      const confirmed = await confirm({
        title: entry.is_dir ? "删除文件夹" : "删除文件",
        body: entry.is_dir
          ? `确定要永久删除文件夹「${entry.name}」及其全部内容吗？此操作无法撤销。`
          : `确定要永久删除文件「${entry.name}」吗？此操作无法撤销。`,
        confirmLabel: "删除",
        cancelLabel: "取消",
        danger: true,
      });
      if (!confirmed) return;

      setDeletingPath(entry.path);
      try {
        const res = await deleteJSON(
          "/api/files",
          { path: entry.path, recursive: entry.is_dir },
          MutationOkResponse,
        );
        if (res?.ok === false) {
          throw new Error("内核拒绝了删除请求");
        }
        if (isSameOrDescendantPath(filePath, entry.path)) {
          onSelectFile(null);
        }
        await queryClient.invalidateQueries({ queryKey: ["fs-list"] });
        await onRefreshList?.();
        showFeedback({ tone: "ok", text: `已删除：${entry.name}` }, 2000);
      } catch (err) {
        showFeedback({
          tone: "error",
          text: `删除失败：${err instanceof Error ? err.message : String(err)}`,
        });
      } finally {
        setDeletingPath(null);
      }
    },
    [
      canDeleteEntry,
      closeMenu,
      confirm,
      deletingPath,
      filePath,
      onRefreshList,
      onSelectFile,
      queryClient,
      showFeedback,
    ],
  );

  return {
    menu,
    feedback,
    deletingPath,
    canOpenDefault,
    canReveal,
    canDeleteEntry,
    openMenuAt,
    closeMenu,
    handleOpenDefault,
    handleReveal,
    handleCopyPath,
    handleDelete,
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
  canOpenDefault,
  canReveal,
  canDelete,
  onClose,
  onOpenDefault,
  onReveal,
  onCopyPath,
  onDelete,
}: {
  menu: FileEntryMenuState | null;
  canOpenDefault: boolean;
  canReveal: boolean;
  canDelete: boolean;
  onClose: () => void;
  onOpenDefault: (entry: FileBrowserEntry) => void;
  onReveal: (entry: FileBrowserEntry) => void;
  onCopyPath: (entry: FileBrowserEntry) => void;
  onDelete: (entry: FileBrowserEntry) => void;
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
    const height = el?.offsetHeight || 168;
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
        title={canOpenDefault ? `用系统默认程序打开 ${entry.name}` : "仅本地桌面端可用"}
        onClick={() => onOpenDefault(entry)}
      >
        <NavExternalIcon size={12} aria-hidden />
        <span>用默认程序打开</span>
        {!canOpenDefault ? <span className={s.menuHint}>仅本机</span> : null}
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
        {!canReveal ? <span className={s.menuHint}>仅本机</span> : null}
      </button>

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

      <div className={s.menuSep} role="separator" />

      <button
        type="button"
        role="menuitem"
        className={s.menuItem}
        data-tone="danger"
        disabled={!canDelete}
        title={canDelete ? `永久删除 ${entry.name}` : "仅本地桌面端工作区内支持删除"}
        onClick={() => onDelete(entry)}
      >
        <ChatDeleteIcon size={12} aria-hidden />
        <span>删除</span>
        {!canDelete ? <span className={s.menuHint}>不可用</span> : null}
      </button>
    </div>,
    document.body,
  );
}
