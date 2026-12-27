import { useEffect, useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import { useActiveTopTab } from "./use-active-top-tab";
import { WorkbenchRailNav } from "./workbench-rail-nav";
import { WorkbenchSidebar } from "./workbench-sidebar";
import { CapabilitySidebar } from "./capability-sidebar";
import { AdvancedSidebar } from "./advanced-sidebar";
import { ShellBrandHeader } from "./shell-brand-header";
import type { WorkbenchRailView } from "./workbench-chat-helpers";
import s from "./app-shell.module.css";

export function AppSidebar() {
  const location = useLocation();
  const activeTab = useActiveTopTab();

  const [manualRailView, setManualRailView] = useState<WorkbenchRailView | null>(null);

  useEffect(() => {
    setManualRailView(null);
  }, [location.pathname, location.search]);

  const routeRailView = useMemo<WorkbenchRailView>(() => {
    if (location.pathname.startsWith("/agents")) return "agents";
    if (location.pathname.startsWith("/groups")) return "groups";
    return "chats";
  }, [location.pathname]);

  const activeRailView = manualRailView ?? routeRailView;

  const renderPaneBody = () => {
    if (activeTab === "skills") return <CapabilitySidebar />;
    if (activeTab === "advanced") return <AdvancedSidebar />;
    return (
      <WorkbenchSidebar
        activeRailView={activeRailView}
        onSelectRailView={setManualRailView}
      />
    );
  };

  return (
    <>
      <div
        className={s.sidebarTopStrip}
        data-testid="shell-sidebar-top-strip"
        data-window-drag
      >
        <div
          className={s.trafficLightZone}
          data-testid="shell-traffic-light-zone"
          aria-hidden="true"
        />
        <ShellBrandHeader />
      </div>

      <div className={s.sidebarBody} data-testid="shell-sidebar-body">
        <WorkbenchRailNav
          activeRailView={activeRailView}
          onSelectRailView={setManualRailView}
        />

        <div
          className={s.dockedPane}
          data-testid="shell-docked-pane"
          data-sidebar-mode="docked"
        >
          <div className={s.paneContent}>{renderPaneBody()}</div>
        </div>
      </div>
    </>
  );
}
