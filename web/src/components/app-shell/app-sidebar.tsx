import { Fragment, useEffect, useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import { usePlatform } from "@hermes/shared-ui";
import { detectHostOS, runtime, type HostOS, type RuntimePlatform } from "@/lib/runtime";
import { useWorkbenchExtensions } from "@/lib/workbench-extensions";
import { useActiveTopTab } from "./use-active-top-tab";
import { WorkbenchRailNav } from "./workbench-rail-nav";
import { WorkbenchSidebar } from "./workbench-sidebar";
import { CapabilitySidebar } from "./capability-sidebar";
import { AdvancedSidebar } from "./advanced-sidebar";
import { ShellBrandHeader } from "./shell-brand-header";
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

export function AppSidebar() {
  const location = useLocation();
  const activeTab = useActiveTopTab();
  const extensions = useWorkbenchExtensions();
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
    return "chats";
  }, [location.pathname]);

  const activeRailView = manualRailView ?? routeRailView;

  const renderPaneBody = () => {
    if (activeTab === "skills") return <CapabilitySidebar />;
    if (activeTab === "advanced") return <AdvancedSidebar />;
    for (let i = extensions.length - 1; i >= 0; i -= 1) {
      const pane = extensions[i].sidebarPanes?.find((entry) => entry.matchPath(location.pathname));
      if (pane) {
        return <Fragment key={`${extensions[i].id}:${pane.id}`}>{pane.render()}</Fragment>;
      }
    }
    return (
      <WorkbenchSidebar
        activeRailView={activeRailView}
        onSelectRailView={setManualRailView}
      />
    );
  };

  return (
    <>
      {!compactRailBrand ? (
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
      ) : null}

      <div
        className={s.sidebarBody}
        data-testid="shell-sidebar-body"
        data-brand-layout={compactRailBrand ? "compact-rail" : "top-strip"}
      >
        <WorkbenchRailNav
          activeRailView={activeRailView}
          showCompactBrand={compactRailBrand}
          onSelectRailView={setManualRailView}
        />

        <div
          className={s.dockedPane}
          data-testid="shell-docked-pane"
          data-sidebar-mode="docked"
          data-top-aligned={compactRailBrand ? "true" : undefined}
        >
          <div className={s.paneContent}>{renderPaneBody()}</div>
        </div>
      </div>
    </>
  );
}
