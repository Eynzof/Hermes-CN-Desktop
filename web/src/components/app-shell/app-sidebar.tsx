import { useActiveTopTab } from "./use-active-top-tab";
import { WorkbenchSidebar } from "./workbench-sidebar";
import { CapabilitySidebar } from "./capability-sidebar";
import { GatewaySidebar } from "./gateway-sidebar";
import { ExternalMemorySidebar } from "./external-memory-sidebar";
import { AdvancedSidebar } from "./advanced-sidebar";
import { PlaceholderSidebar } from "./placeholder-sidebar";

export interface AppSidebarProps {
  /** In workbench dual-rail mode, collapses Rail 2 while keeping Rail 1 docked. */
  paneCollapsed?: boolean;
}

export function AppSidebar({ paneCollapsed = false }: AppSidebarProps) {
  const tab = useActiveTopTab();
  if (tab === "workbench") return <WorkbenchSidebar paneCollapsed={paneCollapsed} />;
  if (tab === "skills") return <CapabilitySidebar />;
  if (tab === "gateway") return <GatewaySidebar />;
  if (tab === "hermesMemory") return <ExternalMemorySidebar />;
  if (tab === "advanced") return <AdvancedSidebar />;
  return <PlaceholderSidebar tab={tab} />;
}
