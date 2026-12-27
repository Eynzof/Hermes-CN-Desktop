import { useEffect, useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import { useAgents } from "@/hooks/use-agents";
import { isAgentChatActive } from "@/components/bots/agent-roster-section";
import { useActiveTopTab } from "./use-active-top-tab";
import { WorkbenchRailNav } from "./workbench-rail-nav";
import { WorkbenchSidebar } from "./workbench-sidebar";
import { CapabilitySidebar } from "./capability-sidebar";
import { AdvancedSidebar } from "./advanced-sidebar";
import { ShellBrandHeader } from "./shell-brand-header";
import { useFloatingSidebar } from "./floating-sidebar-context";
import type { WorkbenchRailView } from "./workbench-chat-helpers";
import s from "./app-shell.module.css";

export function AppSidebar() {
  const location = useLocation();
  const activeTab = useActiveTopTab();
  const { agents } = useAgents();
  const {
    pinned,
    floatingOpen,
    paneVisible,
    handleZoneMouseEnter,
    handleZoneMouseLeave,
  } = useFloatingSidebar();

  const [manualRailView, setManualRailView] = useState<WorkbenchRailView | null>(null);

  useEffect(() => {
    setManualRailView(null);
  }, [location.pathname, location.search]);

  const activeSessionId = location.pathname.startsWith("/tasks/")
    ? decodeURIComponent(location.pathname.slice("/tasks/".length))
    : null;

  const routeRailView = useMemo<WorkbenchRailView>(() => {
    if (location.pathname.startsWith("/agents")) return "agents";
    if (location.pathname.startsWith("/groups")) return "groups";
    if (activeSessionId && agents.some((agent) => isAgentChatActive(agent, activeSessionId))) {
      return "agents";
    }
    return "chats";
  }, [activeSessionId, agents, location.pathname]);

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
      <WorkbenchRailNav
        activeRailView={activeRailView}
        onSelectRailView={setManualRailView}
      />

      {paneVisible ? (
        <div
          className={pinned ? s.dockedPane : s.floatingCard}
          data-testid={pinned ? "shell-docked-pane" : "shell-floating-card"}
          data-sidebar-mode={pinned ? "docked" : "floating"}
          data-open={pinned || floatingOpen ? "true" : "false"}
          onMouseEnter={!pinned ? handleZoneMouseEnter : undefined}
          onMouseLeave={!pinned ? handleZoneMouseLeave : undefined}
        >
          <ShellBrandHeader />
          <div className={s.paneContent}>{renderPaneBody()}</div>
        </div>
      ) : null}
    </>
  );
}
