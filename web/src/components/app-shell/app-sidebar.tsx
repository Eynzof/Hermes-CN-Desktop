import { memo, useEffect, useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import { usePlatform } from "@hermes/shared-ui";
import { detectHostOS, runtime, type HostOS, type RuntimePlatform } from "@/lib/runtime";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useWorkbenchExtensions } from "@/lib/workbench-extensions";
import { isAgentTaskLocation, usePassiveAgents } from "./agent-route-memory";
import { useActiveTopTab } from "./use-active-top-tab";
import {
  WorkbenchExtensionSidebarPane,
  isStandaloneKnowledgeRailOnly,
  resolveMatchingSidebarPane,
} from "./workbench-extension-slots";
import { WorkbenchRailNav } from "./workbench-rail-nav";
import { WorkbenchSidebar } from "./workbench-sidebar";
import { CapabilitySidebar } from "./capability-sidebar";
import { AdvancedSidebar } from "./advanced-sidebar";
import { ShellBrandHeader } from "./shell-brand-header";
import { PlacementSlot } from "@/components/remote-config/placement-slot";
import type { WorkbenchRailView } from "./workbench-chat-helpers";
import s from "./app-shell.module.css";

/**
 * Windows / non-macOS desktop shells render a native OS window titlebar and have
 * no macOS Overlay traffic lights inside the WebView, so they collapse the 44px
 * top strip and place the compact logo + version pill at the top of Rail 1.
 */
export function usesCompactRailBrand(
  platform: RuntimePlatform,
  hostOs: HostOS,
): boolean {
  return (platform === "tauri" || platform === "electron") && hostOs !== "macos";
}

function AppSidebarInner() {
  const location = useLocation();
  const activeTab = useActiveTopTab();
  const extensions = useWorkbenchExtensions();
  const activeProfile = useActiveProfileName();
  const passiveAgents = usePassiveAgents();
  const domPlatform = usePlatform();
  const effectivePlatform: RuntimePlatform =
    runtime.platform !== "web" ? runtime.platform : domPlatform;
  const compactRailBrand = usesCompactRailBrand(effectivePlatform, detectHostOS());

  const [manualRailView, setManualRailView] = useState<WorkbenchRailView | null>(null);

  useEffect(() => {
    setManualRailView(null);
  }, [location.pathname, location.search]);

  const routeRailView = useMemo<WorkbenchRailView>(() => {
    if (location.pathname.startsWith("/agents")) return "agents";
    if (location.pathname.startsWith("/groups")) return "groups";
    if (isAgentTaskLocation(location, passiveAgents, activeProfile)) return "agents";
    return "chats";
  }, [activeProfile, location, passiveAgents]);

  const activeRailView = manualRailView ?? routeRailView;
  const railOnly = isStandaloneKnowledgeRailOnly(location.pathname, activeTab, extensions);

  const renderPaneBody = () => {
    if (activeTab === "skills") return <CapabilitySidebar />;
    if (activeTab === "advanced") return <AdvancedSidebar />;
    const defaultWorkbenchSidebar = (
      <WorkbenchSidebar
        activeRailView={activeRailView}
        onSelectRailView={setManualRailView}
      />
    );
    if (activeTab === null) {
      const matched = resolveMatchingSidebarPane(extensions, location.pathname);
      if (matched) {
        return (
          <WorkbenchExtensionSidebarPane
            paneKey={matched.key}
            pane={matched.pane}
            pathname={location.pathname}
            fallback={defaultWorkbenchSidebar}
          />
        );
      }
    }
    return defaultWorkbenchSidebar;
  };

  return (
    <>
      {!compactRailBrand ? (
        <div
          className={s.sidebarTopStrip}
          data-testid="shell-sidebar-top-strip"
          data-rail-only={railOnly ? "true" : undefined}
          data-window-drag
        >
          <div
            className={s.trafficLightZone}
            data-testid="shell-traffic-light-zone"
            aria-hidden="true"
          />
          {!railOnly ? <ShellBrandHeader /> : null}
        </div>
      ) : null}

      <div
        className={s.sidebarBody}
        data-testid="shell-sidebar-body"
        data-brand-layout={compactRailBrand ? "compact-rail" : "top-strip"}
        data-rail-only={railOnly ? "true" : undefined}
      >
        <WorkbenchRailNav
          activeRailView={activeRailView}
          showCompactBrand={compactRailBrand}
          onSelectRailView={setManualRailView}
        />

        {!railOnly ? (
          <div
            className={s.dockedPane}
            data-testid="shell-docked-pane"
            data-sidebar-mode="docked"
            data-top-aligned={compactRailBrand ? "true" : undefined}
          >
            <div className={s.paneContent}>{renderPaneBody()}</div>
            <PlacementSlot
              slot="sidebar.footer"
              variant="compact"
              requireVerified
              className={s.sidebarFooterSlot}
            />
          </div>
        ) : null}
      </div>
    </>
  );
}

export const AppSidebar = memo(AppSidebarInner);
AppSidebar.displayName = "AppSidebar";
