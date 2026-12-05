import { useRef, type CSSProperties, type ReactNode } from "react";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { appSidebarVisibleAtom } from "@/stores/ui";
import { AppTopBar } from "./app-top-bar";
import { AppRail } from "./app-rail";
import { AppSidebar } from "./app-sidebar";
import { AppStatusBar } from "./app-status-bar";
import { ConnectionTargetNotice } from "./connection-target-notice";
import { ModelOnboardingDialog } from "./model-onboarding-dialog";
import { SidebarResizeHandle } from "./sidebar-resize-handle";
import { rightPanelHostAtom, rightPanelLabelAtom, rightPanelOpenAtom, sidebarWidthAtom } from "./shell-state";
import s from "./app-shell.module.css";

interface AppShellProps {
  children: ReactNode;
}

/**
 * 壳层四栏：图标栏 56 · 侧栏（可拖动、可收起）· 主区 · 右侧面板（有页面挂上时才出现）。
 * 顶栏和状态栏横跨全部四栏。
 */
export function AppShell({ children }: AppShellProps) {
  const shellRef = useRef<HTMLDivElement>(null);
  const sidebarVisible = useAtomValue(appSidebarVisibleAtom);
  const [sidebarWidth, setSidebarWidth] = useAtom(sidebarWidthAtom);
  const rightPanelLabel = useAtomValue(rightPanelLabelAtom);
  const rightPanelOpen = useAtomValue(rightPanelOpenAtom);
  const setRightPanelHost = useSetAtom(rightPanelHostAtom);
  const rightPanelShown = rightPanelLabel !== null && rightPanelOpen;

  return (
    <div
      ref={shellRef}
      className={s.shell}
      data-sidebar-visible={sidebarVisible ? "true" : "false"}
      data-right-panel={rightPanelShown ? "open" : "closed"}
      style={{ "--shell-sidebar-w": `${sidebarWidth}px` } as CSSProperties}
    >
      <div className={s.topbarSlot}>
        <AppTopBar />
      </div>
      <div className={s.railSlot}>
        <AppRail />
      </div>
      <div
        id="app-sidebar"
        className={s.sidebarSlot}
        aria-hidden={sidebarVisible ? undefined : true}
        inert={sidebarVisible ? undefined : true}
      >
        <AppSidebar />
        {sidebarVisible ? (
          <SidebarResizeHandle shellRef={shellRef} width={sidebarWidth} onCommit={setSidebarWidth} />
        ) : null}
      </div>
      <div className={s.mainSlot}>
        <ConnectionTargetNotice />
        {children}
        <ModelOnboardingDialog />
      </div>
      <aside
        id="app-right-panel"
        ref={setRightPanelHost}
        className={s.rightSlot}
        aria-label={rightPanelLabel ?? undefined}
        hidden={!rightPanelShown}
      />
      <div className={s.statusbarSlot}>
        <AppStatusBar />
      </div>
    </div>
  );
}
