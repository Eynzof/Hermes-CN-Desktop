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
import { resolvePersistentSessionId } from "@/lib/session-map";
import { sessionRoute } from "@/lib/session-profile";
import {
  hasBlockingOverlay,
  registerEscapeHandler,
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
import { activeSessionIdAtom, commandPaletteOpenAtom } from "@/stores/ui";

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
    const isBlockedByModal = () => store.get(commandPaletteOpenAtom) || store.get(shortcutCheatsheetOpenAtom);
    const unsubs = [
      registerGlobalShortcut({
        actionId: "panel.sidebar-toggle",
        priority: 70,
        handler: () => {
          if (isBlockedByModal()) return false;
          store.set(toggleSidebarCollapsedAtom);
          return true;
        },
      }),
      registerGlobalShortcut({
        actionId: "nav.new-chat",
        priority: 65,
        handler: () => {
          if (isBlockedByModal()) return false;
          store.set(activeSessionIdAtom, null);
          latestRef.current.navigate("/");
          return true;
        },
      }),
      ...(["nav.history-back", "nav.history-forward"] as const).map((actionId) => registerGlobalShortcut({
        actionId,
        priority: 60,
        handler: () => {
          if (isBlockedByModal()) return false;
          latestRef.current.navigate(actionId === "nav.history-back" ? -1 : 1);
          return true;
        },
      })),
      ...(["nav.session-prev", "nav.session-next"] as const).map((actionId) => registerGlobalShortcut({
        actionId,
        priority: 55,
        handler: (event) => {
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
            actionId === "nav.session-prev" ? -1 : 1,
          );
          if (target) {
            store.set(activeSessionIdAtom, target.id);
            nav(sessionRoute(target.id, target.profile));
          }
          return true;
        },
      })),
      registerGlobalShortcut({
        actionId: "nav.settings",
        priority: 65,
        handler: () => {
          if (isBlockedByModal()) return false;
          latestRef.current.navigate("/common");
          return true;
        },
      }),
      registerGlobalShortcut({
        actionId: "panel.close-preview-rail",
        priority: 90,
        handler: (event) => {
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

      ...(["nav.shortcuts-cheatsheet", "nav.shortcuts-question"] as const).map((actionId) => registerGlobalShortcut({
        actionId,
        priority: 80,
        allowInOverlay: actionId === "nav.shortcuts-cheatsheet",
        handler: (event) => {
          if (event.target instanceof Element && event.target.closest(".cm-content")) return false;
          const open = store.get(shortcutCheatsheetOpenAtom);
          if (store.get(commandPaletteOpenAtom) || hasBlockingOverlay('[data-testid="shortcut-cheatsheet-dialog"]')) return false;
          if (actionId === "nav.shortcuts-question" && open) return false;
          store.set(shortcutCheatsheetOpenAtom, !open);
          return true;
        },
      })),
      registerEscapeHandler({
        id: "panel.dismiss-sidebar-peek",
        priority: 30,
        handler: (event) => {
          if (isBlockedByModal()) return false;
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
