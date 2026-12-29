import { useCallback, useContext, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { scheduleBootPrewarm } from "@/lib/route-prefetch";
import { onShellTopStripDragMouseDown } from "@/lib/window-drag";
import { ArchiveUndoToast } from "@/components/session-actions/archive-undo-toast";
import { NotificationInboxHost } from "@/components/notifications/notification-inbox-host";
import { AppSidebar } from "./app-sidebar";
import { ConnectionTargetNotice } from "./connection-target-notice";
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

interface AppShellProps {
  children: ReactNode;
}

function AppShellLayout({ children }: AppShellProps) {
  const queryClient = useContext(QueryClientContext);
  const activeProfile = useActiveProfileName();
  const [toolbarWidth, setToolbarWidth] = useState<number>(220);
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

  const handleToolbarWidth = useCallback((width: number) => {
    setToolbarWidth((prev) => (Math.abs(prev - width) >= 2 ? width : prev));
  }, []);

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
      data-sidebar-visible="true"
      data-sidebar-resizing={resizing ? "true" : undefined}
      onMouseDown={onShellTopStripDragMouseDown}
    >
      <div id="app-sidebar" className={s.sidebarSlot}>
        <AppSidebar />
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
      </div>

      <div className={s.mainSlot} style={mainStyle}>
        <ShellFloatingToolbar onWidthChange={handleToolbarWidth} />
        <NotificationInboxHost />
        <ConnectionTargetNotice />
        <WorkbenchBannerSlots />
        {children}
        <ArchiveUndoToast />
      </div>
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
