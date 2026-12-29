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
import { useFeatureEnabled } from "@/hooks/use-feature-enabled";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { scheduleBootPrewarm } from "@/lib/route-prefetch";
import { onShellTopStripDragMouseDown } from "@/lib/window-drag";
import { ArchiveUndoToast } from "@/components/session-actions/archive-undo-toast";
import { NotificationInboxHost } from "@/components/notifications/notification-inbox-host";
import { sidebarCollapsedAtom, sidebarPeekingAtom } from "@/stores/sidebar-collapse";
import { AppSidebar } from "./app-sidebar";
import { ConnectionTargetNotice } from "./connection-target-notice";
import { GlobalNavigationShortcuts } from "./global-nav-shortcuts";
import { ShortcutCheatsheetDialog } from "./shortcut-cheatsheet-dialog";
import { WorkbenchBannerSlots } from "./workbench-extension-slots";
import { ShellFloatingToolbar } from "./shell-floating-toolbar";
import { ShellToolbarSlotProvider } from "./shell-toolbar-slot-context";
import { useRememberTopTabPath } from "./use-active-top-tab";
import {
  MIN_WORKBENCH_PANE_WIDTH,
  WORKBENCH_RAIL_WIDTH,
  useSidebarWidth,
} from "./use-sidebar-width";
import s from "./app-shell.module.css";

export const SIDEBAR_PEEK_LEAVE_DEBOUNCE_MS = 200;

interface AppShellProps {
  children: ReactNode;
}

function AppShellLayout({ children }: AppShellProps) {
  const queryClient = useContext(QueryClientContext);
  const activeProfile = useActiveProfileName();
  const [toolbarWidth, setToolbarWidth] = useState<number>(248);
  const collapsed = useAtomValue(sidebarCollapsedAtom);
  const [peeking, setPeeking] = useAtom(sidebarPeekingAtom);
  const edgePeekEnabled = useFeatureEnabled("sidebarEdgePeek");
  const peekLeaveTimerRef = useRef<number | null>(null);
  const {
    paneWidth,
    sidebarWidth,
    maxSidebarWidth,
    resizing,
    onResizeStart,
    onResizeReset,
  } = useSidebarWidth();

  useRememberTopTabPath(activeProfile);

  useEffect(() => {
    if (!queryClient) return;
    return scheduleBootPrewarm(queryClient, activeProfile);
  }, [queryClient, activeProfile]);

  const clearPeekLeaveTimer = useCallback(() => {
    if (peekLeaveTimerRef.current !== null) {
      window.clearTimeout(peekLeaveTimerRef.current);
      peekLeaveTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!collapsed || !edgePeekEnabled) {
      clearPeekLeaveTimer();
      setPeeking(false);
    }
  }, [clearPeekLeaveTimer, collapsed, edgePeekEnabled, setPeeking]);

  useEffect(() => () => clearPeekLeaveTimer(), [clearPeekLeaveTimer]);

  const handlePeekZoneEnter = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!collapsed || !edgePeekEnabled || event.pointerType === "touch") return;
      clearPeekLeaveTimer();
      setPeeking(true);
    },
    [clearPeekLeaveTimer, collapsed, edgePeekEnabled, setPeeking],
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
      clearPeekLeaveTimer();
      peekLeaveTimerRef.current = window.setTimeout(() => {
        peekLeaveTimerRef.current = null;
        setPeeking(false);
      }, SIDEBAR_PEEK_LEAVE_DEBOUNCE_MS);
    },
    [clearPeekLeaveTimer, collapsed, peeking, setPeeking],
  );

  const handleToolbarWidth = useCallback((width: number) => {
    setToolbarWidth((prev) => (Math.abs(prev - width) >= 2 ? width : prev));
  }, []);

  const effectivePeeking = collapsed && edgePeekEnabled && peeking;

  const shellStyle = {
    "--h-workbench-pane-w": `${paneWidth}px`,
    "--h-workbench-sidebar-w": `${sidebarWidth}px`,
  } as CSSProperties;

  const mainStyle = {
    "--h-floating-toolbar-w": `${toolbarWidth}px`,
  } as CSSProperties;

  return (
    <div
      className={s.shell}
      style={shellStyle}
      data-testid="app-shell"
      data-sidebar-layout="dual-rail"
      data-sidebar-visible={collapsed ? "false" : "true"}
      data-sidebar-collapsed={collapsed ? "true" : undefined}
      data-sidebar-peeking={effectivePeeking ? "true" : undefined}
      data-sidebar-resizing={resizing ? "true" : undefined}
      onMouseDown={onShellTopStripDragMouseDown}
    >
      {collapsed && edgePeekEnabled ? (
        <div
          className={s.edgePeekZone}
          data-testid="sidebar-edge-peek-zone"
          aria-hidden="true"
          onPointerEnter={handlePeekZoneEnter}
        />
      ) : null}

      <div
        id="app-sidebar"
        className={s.sidebarSlot}
        data-collapsed={collapsed ? "true" : undefined}
        data-peeking={effectivePeeking ? "true" : undefined}
        onPointerEnter={handleSidebarPointerEnter}
        onPointerLeave={handleSidebarPointerLeave}
      >
        <AppSidebar />
        {!collapsed ? (
          <div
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

      <div className={s.mainSlot} style={mainStyle}>
        <ShellFloatingToolbar onWidthChange={handleToolbarWidth} />
        <NotificationInboxHost />
        <ConnectionTargetNotice />
        <WorkbenchBannerSlots />
        {children}
        <ArchiveUndoToast />
      </div>

      <GlobalNavigationShortcuts />
      <ShortcutCheatsheetDialog />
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
