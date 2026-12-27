import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { ArchiveUndoToast } from "@/components/session-actions/archive-undo-toast";
import { AppSidebar } from "./app-sidebar";
import { ConnectionTargetNotice } from "./connection-target-notice";
import {
  FloatingSidebarProvider,
  useFloatingSidebar,
} from "./floating-sidebar-context";
import { ShellFloatingToolbar } from "./shell-floating-toolbar";
import { rememberTopTabPath } from "./use-active-top-tab";
import s from "./app-shell.module.css";

interface AppShellProps {
  children: ReactNode;
}

function AppShellLayout({
  children,
  sidebarZoneRef,
}: {
  children: ReactNode;
  sidebarZoneRef: React.RefObject<HTMLDivElement | null>;
}) {
  const location = useLocation();
  const activeProfile = useActiveProfileName();
  const { pinned, floatingOpen, handleZoneMouseEnter, handleZoneMouseLeave } =
    useFloatingSidebar();
  const [toolbarWidth, setToolbarWidth] = useState<number>(220);

  useEffect(() => {
    rememberTopTabPath(activeProfile, `${location.pathname}${location.search}`);
  }, [activeProfile, location.pathname, location.search]);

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
      data-sidebar-visible={pinned ? "true" : "false"}
      data-sidebar-pinned={pinned ? "true" : "false"}
      data-sidebar-floating-open={floatingOpen ? "true" : "false"}
    >
      <div
        id="app-sidebar"
        ref={sidebarZoneRef}
        className={s.sidebarSlot}
        onMouseEnter={handleZoneMouseEnter}
        onMouseLeave={handleZoneMouseLeave}
      >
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
  const sidebarZoneRef = useRef<HTMLDivElement | null>(null);
  return (
    <FloatingSidebarProvider zoneRef={sidebarZoneRef}>
      <AppShellLayout sidebarZoneRef={sidebarZoneRef}>{children}</AppShellLayout>
    </FloatingSidebarProvider>
  );
}
