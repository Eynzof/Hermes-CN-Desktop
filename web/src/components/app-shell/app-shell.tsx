import {
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { useAtom, useAtomValue } from "jotai";
import { QueryClientContext } from "@tanstack/react-query";
import { useLocation } from "react-router-dom";
import { useFeatureEnabled } from "@/hooks/use-feature-enabled";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { scheduleGroupsIdlePrewarm } from "@/hooks/use-group-prefetch";
import { afterFirstPaint } from "@/lib/first-paint";
import { scheduleBootPrewarm } from "@/lib/route-prefetch";
import { onShellTopStripDragMouseDown } from "@/lib/window-drag";
import { useWorkbenchExtensions } from "@/lib/workbench-extensions";
import { ArchiveUndoToast } from "@/components/session-actions/archive-undo-toast";
import { FileExportToast } from "./file-export-toast";
import { NotificationInboxHost } from "@/components/notifications/notification-inbox-host";
import { sidebarCollapsedAtom, sidebarPeekingAtom } from "@/stores/sidebar-collapse";
import { AppSidebar } from "./app-sidebar";
import { ConnectionTargetNotice } from "./connection-target-notice";
import { GlobalNavigationShortcuts } from "./global-nav-shortcuts";
import { ShortcutCheatsheetDialog } from "./shortcut-cheatsheet-dialog";
import { UnifiedPreviewModal } from "@/features/preview";
import {
  WorkbenchBannerSlots,
  isStandaloneKnowledgeRailOnly,
} from "./workbench-extension-slots";
import { ShellFloatingToolbar } from "./shell-floating-toolbar";
import { ShellToolbarSlotProvider } from "./shell-toolbar-slot-context";
import { useActiveTopTab, useRememberTopTabPath } from "./use-active-top-tab";
import {
  MIN_WORKBENCH_PANE_WIDTH,
  WORKBENCH_RAIL_WIDTH,
  useSidebarWidth,
} from "./use-sidebar-width";
import s from "./app-shell.module.css";

export const SIDEBAR_PEEK_LEAVE_DEBOUNCE_MS = 200;

const PORTAL_OVERLAY_SELECTOR =
  '[role="menu"], [role="dialog"], [role="alertdialog"], [data-radix-popper-content-wrapper]';
const FLOATING_MENU_SELECTOR = '[role="menu"], [data-radix-popper-content-wrapper]';

function hasOpenFloatingMenu(): boolean {
  if (typeof document === "undefined") return false;
  return document.querySelector(FLOATING_MENU_SELECTOR) !== null;
}

function isInsidePortalOverlay(target: EventTarget | null): boolean {
  if (typeof Element === "undefined" || !(target instanceof Element)) return false;
  return Boolean(target.closest(PORTAL_OVERLAY_SELECTOR));
}

interface AppShellProps {
  children: ReactNode;
}

function AppShellLayout({ children }: AppShellProps) {
  const queryClient = useContext(QueryClientContext);
  const location = useLocation();
  const activeTab = useActiveTopTab();
  const extensions = useWorkbenchExtensions();
  const activeProfile = useActiveProfileName();
  const railOnly = isStandaloneKnowledgeRailOnly(location.pathname, activeTab, extensions);
  const [toolbarWidth, setToolbarWidth] = useState<number>(248);
  const collapsed = useAtomValue(sidebarCollapsedAtom);
  const [peeking, setPeeking] = useAtom(sidebarPeekingAtom);
  const edgePeekEnabled = useFeatureEnabled("sidebarEdgePeek");
  const shellRef = useRef<HTMLDivElement | null>(null);
  const resizeHandleRef = useRef<HTMLDivElement | null>(null);
  const sidebarSlotRef = useRef<HTMLDivElement | null>(null);
  const edgePeekZoneRef = useRef<HTMLDivElement | null>(null);
  const peekLeaveTimerRef = useRef<number | null>(null);
  const deferredLeaveRef = useRef(false);
  const {
    paneWidth,
    sidebarWidth,
    maxSidebarWidth,
    resizing,
    onResizeStart,
    onResizeReset,
  } = useSidebarWidth({ shellRef, handleRef: resizeHandleRef });

  useRememberTopTabPath(activeProfile);

  useEffect(() => afterFirstPaint(() => {
    if (!queryClient) return;
    const cancelBoot = scheduleBootPrewarm(queryClient, activeProfile);
    const cancelGroups = scheduleGroupsIdlePrewarm(queryClient);
    return () => {
      cancelBoot();
      cancelGroups();
    };
  }), [queryClient, activeProfile]);

  const clearPeekLeaveTimer = useCallback(() => {
    deferredLeaveRef.current = false;
    if (peekLeaveTimerRef.current !== null) {
      window.clearTimeout(peekLeaveTimerRef.current);
      peekLeaveTimerRef.current = null;
    }
  }, []);

  const dismissPeekNow = useCallback(() => {
    clearPeekLeaveTimer();
    setPeeking(false);
  }, [clearPeekLeaveTimer, setPeeking]);

  const schedulePeekLeave = useCallback(() => {
    clearPeekLeaveTimer();
    peekLeaveTimerRef.current = window.setTimeout(() => {
      peekLeaveTimerRef.current = null;
      // Keep the peeking sidebar open while a row/folder context menu or popover is open.
      if (hasOpenFloatingMenu()) {
        deferredLeaveRef.current = true;
        return;
      }
      setPeeking(false);
    }, SIDEBAR_PEEK_LEAVE_DEBOUNCE_MS);
  }, [clearPeekLeaveTimer, setPeeking]);

  const effectivePeeking = collapsed && edgePeekEnabled && peeking;
  const isSidebarHidden = collapsed && !effectivePeeking;

  useEffect(() => {
    if (!collapsed || !edgePeekEnabled) {
      clearPeekLeaveTimer();
      setPeeking(false);
    }
  }, [clearPeekLeaveTimer, collapsed, edgePeekEnabled, setPeeking]);

  // Blur any focused element left inside the sidebar when it collapses out of view.
  useEffect(() => {
    if (!isSidebarHidden) return;
    const active = typeof document !== "undefined" ? document.activeElement : null;
    if (active instanceof HTMLElement && sidebarSlotRef.current?.contains(active)) {
      active.blur();
    }
  }, [isSidebarHidden]);

  // While peeking, collapse cleanly on window blur, viewport exit, or clicks outside
  // #app-sidebar (ignoring Portal menus/dialogs/popovers).
  useEffect(() => {
    if (!effectivePeeking) return;

    const onWindowBlur = () => {
      dismissPeekNow();
    };
    const onDocumentLeave = () => {
      if (hasOpenFloatingMenu()) {
        deferredLeaveRef.current = true;
        return;
      }
      dismissPeekNow();
    };
    const onOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node) {
        if (sidebarSlotRef.current?.contains(target)) return;
        if (edgePeekZoneRef.current?.contains(target)) return;
      }
      if (isInsidePortalOverlay(target)) return;
      dismissPeekNow();
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!deferredLeaveRef.current || hasOpenFloatingMenu()) return;
      const target = event.target;
      if (
        target instanceof Node &&
        (sidebarSlotRef.current?.contains(target) || edgePeekZoneRef.current?.contains(target))
      ) {
        deferredLeaveRef.current = false;
        return;
      }
      deferredLeaveRef.current = false;
      schedulePeekLeave();
    };

    window.addEventListener("blur", onWindowBlur);
    document.documentElement.addEventListener("mouseleave", onDocumentLeave);
    document.documentElement.addEventListener("pointerleave", onDocumentLeave);
    document.addEventListener("pointerdown", onOutsidePointerDown, true);
    document.addEventListener("pointermove", onPointerMove);
    return () => {
      window.removeEventListener("blur", onWindowBlur);
      document.documentElement.removeEventListener("mouseleave", onDocumentLeave);
      document.documentElement.removeEventListener("pointerleave", onDocumentLeave);
      document.removeEventListener("pointerdown", onOutsidePointerDown, true);
      document.removeEventListener("pointermove", onPointerMove);
    };
  }, [dismissPeekNow, effectivePeeking, schedulePeekLeave]);

  useEffect(() => () => clearPeekLeaveTimer(), [clearPeekLeaveTimer]);

  const handlePeekZoneEnter = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!collapsed || !edgePeekEnabled || event.pointerType === "touch") return;
      clearPeekLeaveTimer();
      setPeeking(true);
    },
    [clearPeekLeaveTimer, collapsed, edgePeekEnabled, setPeeking],
  );

  const handlePeekZoneLeave = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!collapsed || !edgePeekEnabled || event.pointerType === "touch") return;
      schedulePeekLeave();
    },
    [collapsed, edgePeekEnabled, schedulePeekLeave],
  );

  const handleSidebarPointerEnter = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!collapsed || !edgePeekEnabled || event.pointerType === "touch") return;
      clearPeekLeaveTimer();
    },
    [clearPeekLeaveTimer, collapsed, edgePeekEnabled],
  );

  const handleSidebarPointerLeave = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!collapsed || !peeking || event.pointerType === "touch") return;
      schedulePeekLeave();
    },
    [collapsed, peeking, schedulePeekLeave],
  );

  const handleToolbarWidth = useCallback((width: number) => {
    setToolbarWidth((prev) => (Math.abs(prev - width) >= 2 ? width : prev));
  }, []);

  const effectivePaneWidth = railOnly ? 0 : paneWidth;
  const effectiveSidebarWidth = railOnly ? WORKBENCH_RAIL_WIDTH : sidebarWidth;

  const shellStyle = {
    "--h-workbench-pane-w": `${effectivePaneWidth}px`,
    "--h-workbench-sidebar-w": `${effectiveSidebarWidth}px`,
  } as CSSProperties;

  const mainStyle = {
    "--h-floating-toolbar-w": `${toolbarWidth}px`,
  } as CSSProperties;

  return (
    <div
      ref={shellRef}
      className={s.shell}
      style={shellStyle}
      data-testid="app-shell"
      data-sidebar-layout="dual-rail"
      data-sidebar-visible={collapsed ? "false" : "true"}
      data-sidebar-collapsed={collapsed ? "true" : undefined}
      data-sidebar-rail-only={railOnly ? "true" : undefined}
      data-sidebar-peeking={effectivePeeking ? "true" : undefined}
      data-sidebar-resizing={resizing ? "true" : undefined}
      onMouseDown={onShellTopStripDragMouseDown}
    >
      {collapsed && edgePeekEnabled ? (
        <div
          ref={edgePeekZoneRef}
          className={s.edgePeekZone}
          data-testid="sidebar-edge-peek-zone"
          aria-hidden="true"
          onPointerEnter={handlePeekZoneEnter}
          onPointerLeave={handlePeekZoneLeave}
        />
      ) : null}

      <div
        ref={sidebarSlotRef}
        id="app-sidebar"
        className={s.sidebarSlot}
        data-collapsed={collapsed ? "true" : undefined}
        data-sidebar-mode={railOnly ? "rail-only" : undefined}
        data-peeking={effectivePeeking ? "true" : undefined}
        aria-hidden={isSidebarHidden ? true : undefined}
        inert={isSidebarHidden ? true : undefined}
        onPointerEnter={handleSidebarPointerEnter}
        onPointerLeave={handleSidebarPointerLeave}
      >
        <AppSidebar />
        {!collapsed && !railOnly ? (
          <div
            ref={resizeHandleRef}
            className={s.sidebarResizeHandle}
            role="separator"
            aria-orientation="vertical"
            aria-label="调整侧边栏宽度"
            aria-valuemin={MIN_WORKBENCH_PANE_WIDTH + WORKBENCH_RAIL_WIDTH}
            aria-valuemax={maxSidebarWidth}
            aria-valuenow={sidebarWidth}
            title="拖拽调整侧边栏宽度，双击恢复默认"
            data-testid="sidebar-resize-handle"
            data-resizing={resizing ? "true" : undefined}
            data-no-drag="true"
            onPointerDown={onResizeStart}
            onDoubleClick={onResizeReset}
          />
        ) : null}
      </div>

      <div className={s.mainSlot} style={mainStyle} data-testid="app-shell-main-slot">
        <ShellFloatingToolbar onWidthChange={handleToolbarWidth} />
        <NotificationInboxHost />
        <div className={s.topBannerStack} data-testid="shell-top-banner-stack">
          <ConnectionTargetNotice />
          <WorkbenchBannerSlots />
        </div>
        <div className={s.mainRoutePane}>{children}</div>
        <ArchiveUndoToast />
        <FileExportToast />
      </div>

      <GlobalNavigationShortcuts />
      <ShortcutCheatsheetDialog />
      <UnifiedPreviewModal />
    </div>
  );
}

export function AppShell({ children }: AppShellProps) {
  return (
    <ShellToolbarSlotProvider>
      <AppShellLayout>{children}</AppShellLayout>
    </ShellToolbarSlotProvider>
  );
}
