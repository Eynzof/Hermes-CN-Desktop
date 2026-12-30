import { useEffect, useRef } from "react";
import { useStore } from "jotai";
import { useLocation, useNavigate } from "react-router-dom";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { previewPanelStorageKey } from "@/hooks/use-session-preview-panel";
import {
  PREVIEW_PANEL_QUERY_KEY,
  UNSAVED_DISCARD_CONFIRM,
  normalizePreviewPanel,
  type PreviewPanel,
} from "@/lib/preview-rail";
import { detectHostOS, type HostOS } from "@/lib/runtime";
import { resolvePersistentSessionId } from "@/lib/session-map";
import { sessionRoute } from "@/lib/session-profile";
import {
  hasBlockingOverlay,
  isEditableTarget,
  isTerminalTarget,
  registerGlobalShortcut,
} from "@/lib/shortcut-registry";
import { readUiValue, removeUiValue } from "@/lib/ui-store";
import { useOptionalConfirm } from "@/lib/use-confirm";
import { previewEditorDirtyAtom } from "@/stores/preview-rail";
import {
  shortcutCheatsheetOpenAtom,
  sidebarPeekingAtom,
  toggleSidebarCollapsedAtom,
  visibleSidebarSessionsAtom,
  type VisibleSidebarSession,
} from "@/stores/sidebar-collapse";
import {
  closeTerminalDockAtom,
  consoleRouteActiveAtom,
  toggleTerminalDockAtom,
} from "@/stores/terminal";
import { activeSessionIdAtom, commandPaletteOpenAtom } from "@/stores/ui";

const MODAL_DIALOG_SELECTOR = '[aria-modal="true"], [role="dialog"], [role="alertdialog"]';
const MODAL_OR_MENU_SELECTOR = `${MODAL_DIALOG_SELECTOR}, [role="menu"]`;

export function isPrimaryPlatformMod(event: KeyboardEvent, hostOS: HostOS): boolean {
  if (hostOS === "macos") return event.metaKey && !event.ctrlKey;
  return event.ctrlKey && !event.metaKey;
}

function isCodeEditorOrTerminalTarget(target: EventTarget | null): boolean {
  if (!target || typeof HTMLElement === "undefined") return false;
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(target.closest(".cm-content, .xterm-helper-textarea"));
}

function hasOpenDomOverlay(includeMenu: boolean): boolean {
  if (typeof document === "undefined") return false;
  return document.querySelector(includeMenu ? MODAL_OR_MENU_SELECTOR : MODAL_DIALOG_SELECTOR) !== null;
}

function hasNonCheatsheetModal(): boolean {
  if (typeof document === "undefined") return false;
  const overlays = document.querySelectorAll(MODAL_DIALOG_SELECTOR);
  for (const el of Array.from(overlays)) {
    if (el.getAttribute("data-testid") !== "shortcut-cheatsheet-dialog") return true;
  }
  return false;
}

export function extractTaskIdFromPathname(pathname: string): string | null {
  if (!pathname.startsWith("/tasks/")) return null;
  const raw = pathname.slice("/tasks/".length).split("/")[0] ?? "";
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function normalizeSessionLookupId(id: string | null | undefined): string | null {
  if (!id) return null;
  return resolvePersistentSessionId(id) ?? id;
}

export function findAdjacentVisibleSession(
  visible: readonly VisibleSidebarSession[],
  current: { id: string | null; profile: string },
  direction: -1 | 1,
): VisibleSidebarSession | null {
  if (visible.length === 0) return null;
  if (!current.id) {
    return direction > 0 ? visible[0]! : visible[visible.length - 1]!;
  }
  const canonicalCurrentId = normalizeSessionLookupId(current.id);
  const idMatches = (candidateId: string) =>
    candidateId === current.id ||
    (canonicalCurrentId !== null && normalizeSessionLookupId(candidateId) === canonicalCurrentId);

  let idx = visible.findIndex(
    (item) => item.profile === current.profile && idMatches(item.id),
  );
  if (idx < 0) {
    idx = visible.findIndex((item) => idMatches(item.id));
  }
  if (idx < 0) {
    return direction > 0 ? visible[0]! : visible[visible.length - 1]!;
  }
  const nextIdx = idx + direction;
  if (nextIdx < 0 || nextIdx >= visible.length) return null;
  return visible[nextIdx]!;
}

export interface OpenPreviewRailTarget {
  storageKey: string;
  hasUrlParam: boolean;
  activePanel: PreviewPanel;
}

/**
 * Resolve whether the right Preview Rail is currently open on the active route,
 * reading the exact authoritative sources consumed by `useSessionPreviewPanel`.
 */
export function resolveOpenPreviewRailTarget(
  pathname: string,
  search: string,
  activeProfile: string,
): OpenPreviewRailTarget | null {
  const urlTaskId = extractTaskIdFromPathname(pathname);
  if (!urlTaskId) return null;
  const persistentId = resolvePersistentSessionId(urlTaskId) ?? urlTaskId;
  const storageKey = previewPanelStorageKey(activeProfile, persistentId);
  const params = new URLSearchParams(search);
  const fromUrl = params.get(PREVIEW_PANEL_QUERY_KEY);
  const hasUrlParam = fromUrl !== null;
  const saved = readUiValue<PreviewPanel | string | null>(storageKey, null);
  if (!hasUrlParam && saved === null) return null;
  const activePanel = hasUrlParam ? normalizePreviewPanel(fromUrl) : normalizePreviewPanel(saved);
  return { storageKey, hasUrlParam, activePanel };
}

/**
 * Headless component mounted inside `AppShell` that registers disciplined,
 * IME-safe global navigation and panel shortcuts in the unified shortcut registry.
 */
export function GlobalNavigationShortcuts() {
  const navigate = useNavigate();
  const location = useLocation();
  const store = useStore();
  const activeProfile = useActiveProfileName();
  const confirmApi = useOptionalConfirm();

  const latestRef = useRef({ navigate, location, activeProfile, confirmApi });
  latestRef.current = { navigate, location, activeProfile, confirmApi };

  useEffect(() => {
    const hostOS = detectHostOS();
    const isMac = hostOS === "macos";

    const isBlockedByModal = () =>
      store.get(commandPaletteOpenAtom) ||
      store.get(shortcutCheatsheetOpenAtom) ||
      hasOpenDomOverlay(false) ||
      hasBlockingOverlay();

    const unsubs = [
      // Ctrl+`: toggle global embedded terminal drawer (works everywhere, including inside terminal)
      registerGlobalShortcut({
        id: "panel.terminal-toggle",
        label: "打开 / 收起内置终端",
        group: "panels",
        keys: { mac: "Ctrl+`", other: "Ctrl+`" },
        priority: 95,
        allowInEditable: true,
        handler: (event) => {
          if (!event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
          if (event.key !== "`" && event.code !== "Backquote") return;
          if (isBlockedByModal()) return false;
          event.preventDefault();
          if (store.get(consoleRouteActiveAtom)) {
            store.set(closeTerminalDockAtom);
            if (latestRef.current.location.key !== "default") {
              latestRef.current.navigate(-1);
            } else {
              latestRef.current.navigate("/");
            }
          } else {
            store.set(toggleTerminalDockAtom);
          }
          return true;
        },
      }),

      // ⌘\ (Ctrl+\): toggle Arc-style sidebar collapse
      registerGlobalShortcut({
        id: "panel.sidebar-toggle",
        label: "折叠 / 展开侧边栏",
        group: "panels",
        keys: { mac: "⌘\\", other: "Ctrl+\\" },
        priority: 70,
        allowInEditable: true,
        handler: (event) => {
          if (!isPrimaryPlatformMod(event, hostOS) || event.altKey || event.shiftKey) return;
          if (event.key !== "\\" && event.code !== "Backslash") return;
          if (isBlockedByModal()) return false;
          event.preventDefault();
          store.set(toggleSidebarCollapsedAtom);
          return true;
        },
      }),

      // ⌘N (Ctrl+N): start a new chat
      registerGlobalShortcut({
        id: "nav.new-chat",
        label: "新建对话",
        group: "navigation",
        keys: { mac: "⌘N", other: "Ctrl+N" },
        priority: 65,
        allowInEditable: false,
        handler: (event) => {
          if (!isPrimaryPlatformMod(event, hostOS) || event.altKey || event.shiftKey) return;
          if (event.key.toLowerCase() !== "n") return;
          if (isBlockedByModal()) return false;
          event.preventDefault();
          store.set(activeSessionIdAtom, null);
          latestRef.current.navigate("/");
          return true;
        },
      }),

      // ⌘[ (Alt+← on Win/Linux): router history back
      registerGlobalShortcut({
        id: "nav.history-back",
        label: "返回上一页",
        group: "navigation",
        keys: { mac: "⌘[", other: "Alt+←" },
        priority: 60,
        allowInEditable: false,
        handler: (event) => {
          const matched = isMac
            ? event.metaKey &&
              !event.ctrlKey &&
              !event.altKey &&
              !event.shiftKey &&
              (event.key === "[" || event.code === "BracketLeft")
            : event.altKey &&
              !event.metaKey &&
              !event.ctrlKey &&
              !event.shiftKey &&
              event.key === "ArrowLeft";
          if (!matched) return;
          if (isBlockedByModal()) return false;
          event.preventDefault();
          latestRef.current.navigate(-1);
          return true;
        },
      }),

      // ⌘] (Alt+→ on Win/Linux): router history forward
      registerGlobalShortcut({
        id: "nav.history-forward",
        label: "前进到下一页",
        group: "navigation",
        keys: { mac: "⌘]", other: "Alt+→" },
        priority: 60,
        allowInEditable: false,
        handler: (event) => {
          const matched = isMac
            ? event.metaKey &&
              !event.ctrlKey &&
              !event.altKey &&
              !event.shiftKey &&
              (event.key === "]" || event.code === "BracketRight")
            : event.altKey &&
              !event.metaKey &&
              !event.ctrlKey &&
              !event.shiftKey &&
              event.key === "ArrowRight";
          if (!matched) return;
          if (isBlockedByModal()) return false;
          event.preventDefault();
          latestRef.current.navigate(1);
          return true;
        },
      }),

      // ⌥↑ / ⌥↓ (Alt+↑ / Alt+↓): jump to previous / next visible session in sidebar order
      registerGlobalShortcut({
        id: "nav.session-prev",
        label: "上一条对话",
        group: "navigation",
        keys: { mac: "⌥↑", other: "Alt+↑" },
        priority: 55,
        allowInEditable: false,
        handler: (event) => {
          if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
          if (event.key !== "ArrowUp") return;
          if (isBlockedByModal()) return false;
          const visible = store.get(visibleSidebarSessionsAtom);
          if (visible.length === 0) return;
          event.preventDefault();
          const { location: loc, activeProfile: profile, navigate: nav } = latestRef.current;
          const routeId = extractTaskIdFromPathname(loc.pathname);
          const currentId = routeId ?? store.get(activeSessionIdAtom);
          const routeProfile = new URLSearchParams(loc.search).get("profile")?.trim() || profile;
          const target = findAdjacentVisibleSession(
            visible,
            { id: currentId, profile: routeProfile },
            -1,
          );
          if (target) {
            store.set(activeSessionIdAtom, target.id);
            nav(sessionRoute(target.id, target.profile));
          }
          return true;
        },
      }),

      registerGlobalShortcut({
        id: "nav.session-next",
        label: "下一条对话",
        group: "navigation",
        keys: { mac: "⌥↓", other: "Alt+↓" },
        priority: 55,
        allowInEditable: false,
        handler: (event) => {
          if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
          if (event.key !== "ArrowDown") return;
          if (isBlockedByModal()) return false;
          const visible = store.get(visibleSidebarSessionsAtom);
          if (visible.length === 0) return;
          event.preventDefault();
          const { location: loc, activeProfile: profile, navigate: nav } = latestRef.current;
          const routeId = extractTaskIdFromPathname(loc.pathname);
          const currentId = routeId ?? store.get(activeSessionIdAtom);
          const routeProfile = new URLSearchParams(loc.search).get("profile")?.trim() || profile;
          const target = findAdjacentVisibleSession(
            visible,
            { id: currentId, profile: routeProfile },
            1,
          );
          if (target) {
            store.set(activeSessionIdAtom, target.id);
            nav(sessionRoute(target.id, target.profile));
          }
          return true;
        },
      }),

      // ⌘, (Ctrl+,): open Settings (/common)
      registerGlobalShortcut({
        id: "nav.settings",
        label: "打开设置",
        group: "navigation",
        keys: { mac: "⌘,", other: "Ctrl+," },
        priority: 65,
        allowInEditable: true,
        handler: (event) => {
          if (!isPrimaryPlatformMod(event, hostOS) || event.altKey || event.shiftKey) return;
          if (event.key !== "," && event.code !== "Comma") return;
          if (isBlockedByModal()) return false;
          event.preventDefault();
          latestRef.current.navigate("/common");
          return true;
        },
      }),

      // ⌘W (Ctrl+W): close right Preview Rail first; leave default close intact when closed
      registerGlobalShortcut({
        id: "panel.close-preview-rail",
        label: "关闭右侧预览分栏",
        group: "panels",
        keys: { mac: "⌘W", other: "Ctrl+W" },
        priority: 90,
        allowInEditable: true,
        handler: (event) => {
          if (!isPrimaryPlatformMod(event, hostOS) || event.altKey || event.shiftKey) return;
          if (event.key.toLowerCase() !== "w") return;
          if (isTerminalTarget(event.target)) return false;
          if (isBlockedByModal()) return false;
          const { location: loc, activeProfile: profile, confirmApi: confirm } = latestRef.current;
          const openTarget = resolveOpenPreviewRailTarget(loc.pathname, loc.search, profile);
          if (!openTarget) return false;

          event.preventDefault();
          const closeNow = () => {
            removeUiValue(openTarget.storageKey);
            const { location: currentLoc, navigate: currentNav } = latestRef.current;
            const params = new URLSearchParams(currentLoc.search);
            if (params.has(PREVIEW_PANEL_QUERY_KEY)) {
              params.delete(PREVIEW_PANEL_QUERY_KEY);
              const nextSearch = params.toString();
              currentNav(
                {
                  pathname: currentLoc.pathname,
                  search: nextSearch ? `?${nextSearch}` : "",
                  hash: currentLoc.hash,
                },
                { replace: true },
              );
            }
          };

          const shouldConfirmDirty =
            openTarget.activePanel === "files" && store.get(previewEditorDirtyAtom);
          if (shouldConfirmDirty && confirm) {
            void confirm
              .confirm({
                title: "放弃未保存的修改？",
                body: UNSAVED_DISCARD_CONFIRM,
                confirmLabel: "放弃并关闭",
                cancelLabel: "继续编辑",
                danger: true,
              })
              .then((accepted) => {
                if (accepted) {
                  store.set(previewEditorDirtyAtom, false);
                  closeNow();
                }
              });
          } else {
            closeNow();
          }
          return true;
        },
      }),

      // ⌘/ (Ctrl+/): toggle auto-generated shortcut cheatsheet dialog
      registerGlobalShortcut({
        id: "nav.shortcuts-cheatsheet",
        label: "快捷键速查表",
        group: "navigation",
        keys: { mac: "⌘/", other: "Ctrl+/" },
        priority: 80,
        allowInEditable: true,
        handler: (event) => {
          if (!isPrimaryPlatformMod(event, hostOS) || event.altKey || event.shiftKey) return;
          if (event.key !== "/" && event.code !== "Slash") return;
          if (isCodeEditorOrTerminalTarget(event.target)) return;
          const currentlyOpen = store.get(shortcutCheatsheetOpenAtom);
          if (!currentlyOpen && (store.get(commandPaletteOpenAtom) || hasNonCheatsheetModal())) {
            return false;
          }
          event.preventDefault();
          store.set(shortcutCheatsheetOpenAtom, !currentlyOpen);
          return true;
        },
      }),

      // Layered Escape: dismiss peeking sidebar (z=45) before lower drilldown (25) / right overlay (10),
      // while still respecting modals, command palette, popovers, menus, and editable inputs.
      registerGlobalShortcut({
        id: "panel.dismiss-sidebar-peek",
        priority: 30,
        allowInEditable: false,
        handler: (event) => {
          if (
            event.defaultPrevented ||
            event.key !== "Escape" ||
            event.metaKey ||
            event.ctrlKey ||
            event.altKey ||
            event.shiftKey
          ) {
            return;
          }
          if (isEditableTarget(event.target)) return;
          if (
            store.get(commandPaletteOpenAtom) ||
            store.get(shortcutCheatsheetOpenAtom) ||
            hasBlockingOverlay() ||
            hasOpenDomOverlay(true)
          ) {
            return;
          }
          if (!store.get(sidebarPeekingAtom)) return;
          event.preventDefault();
          store.set(sidebarPeekingAtom, false);
          return true;
        },
      }),
    ];

    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, [store]);

  return null;
}
