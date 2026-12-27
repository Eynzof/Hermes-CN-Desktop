import { useCallback, useContext, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { scheduleBootPrewarm } from "@/lib/route-prefetch";
import { onShellTopStripDragMouseDown } from "@/lib/window-drag";
import { ArchiveUndoToast } from "@/components/session-actions/archive-undo-toast";
import { AppSidebar } from "./app-sidebar";
import { ConnectionTargetNotice } from "./connection-target-notice";
import { ShellFloatingToolbar } from "./shell-floating-toolbar";
import { ShellToolbarSlotProvider } from "./shell-toolbar-slot-context";
import { useRememberTopTabPath } from "./use-active-top-tab";
import s from "./app-shell.module.css";

interface AppShellProps {
  children: ReactNode;
}

function AppShellLayout({ children }: AppShellProps) {
  const queryClient = useContext(QueryClientContext);
  const activeProfile = useActiveProfileName();
  const [toolbarWidth, setToolbarWidth] = useState<number>(220);

  useRememberTopTabPath(activeProfile);

  useEffect(() => {
    if (!queryClient) return;
    return scheduleBootPrewarm(queryClient, activeProfile);
  }, [queryClient, activeProfile]);

  const handleToolbarWidth = useCallback((width: number) => {
    setToolbarWidth((prev) => (Math.abs(prev - width) >= 2 ? width : prev));
  }, []);

  const mainStyle = {
    "--h-floating-toolbar-w": `${toolbarWidth}px`,
  } as CSSProperties;

  return (
    <div
      className={s.shell}
      data-testid="app-shell"
      data-sidebar-layout="dual-rail"
      data-sidebar-visible="true"
      onMouseDown={onShellTopStripDragMouseDown}
    >
      <div id="app-sidebar" className={s.sidebarSlot}>
        <AppSidebar />
      </div>

      <div className={s.mainSlot} style={mainStyle}>
        <ShellFloatingToolbar onWidthChange={handleToolbarWidth} />
        <ConnectionTargetNotice />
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
