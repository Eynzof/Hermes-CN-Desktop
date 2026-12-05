import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { useAtom, useAtomValue } from "jotai";
import { appSidebarVisibleAtom } from "@/stores/ui";
import { AppTopBar } from "./app-top-bar";
import { AppRail } from "./app-rail";
import { AppSidebar } from "./app-sidebar";
import { ConnectionTargetNotice } from "./connection-target-notice";
import { ModelOnboardingDialog } from "./model-onboarding-dialog";
import { ResizeHandle } from "./resize-handle";
import { RightPanelFrame } from "./right-panel-frame";
import {
  RIGHT_PANEL_WIDTH,
  SIDEBAR_WIDTH,
  rightPanelLabelAtom,
  rightPanelMaximizedAtom,
  rightPanelOpenAtom,
  rightPanelWidthAtom,
  sidebarWidthAtom,
} from "./shell-state";
import s from "./app-shell.module.css";

interface AppShellProps {
  children: ReactNode;
}

/**
 * 壳层四栏：图标栏 56 · 侧栏（可拖动、可收起）· 主区 · 右侧面板（有页面挂上标签时才出现，可拖动、
 * 可放大盖住主区）。顶栏横跨全部四栏。原来的底部状态栏收进了图标栏底部的网关状态点（gateway-status.tsx）。
 */
export function AppShell({ children }: AppShellProps) {
  const shellRef = useRef<HTMLDivElement>(null);
  const sidebarVisible = useAtomValue(appSidebarVisibleAtom);
  const [sidebarWidth, setSidebarWidth] = useAtom(sidebarWidthAtom);
  const rightPanelLabel = useAtomValue(rightPanelLabelAtom);
  const rightPanelOpen = useAtomValue(rightPanelOpenAtom);
  const [rightPanelWidth, setRightPanelWidth] = useAtom(rightPanelWidthAtom);
  const [rightPanelMaximized, setRightPanelMaximized] = useAtom(rightPanelMaximizedAtom);
  const rightPanelShown = rightPanelLabel !== null && rightPanelOpen;
  const maximized = rightPanelShown && rightPanelMaximized;

  // 面板收起、或这一页没有标签了，就退出放大。
  useEffect(() => {
    if (!rightPanelShown) setRightPanelMaximized(false);
  }, [rightPanelShown, setRightPanelMaximized]);

  return (
    <div
      ref={shellRef}
      className={s.shell}
      data-sidebar-visible={sidebarVisible ? "true" : "false"}
      data-right-panel={maximized ? "max" : rightPanelShown ? "open" : "closed"}
      style={{ "--shell-sidebar-w": `${sidebarWidth}px`, "--shell-right-w": `${rightPanelWidth}px` } as CSSProperties}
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
          <ResizeHandle
            shellRef={shellRef}
            edge="right"
            cssVar="--shell-sidebar-w"
            limits={SIDEBAR_WIDTH}
            width={sidebarWidth}
            label="调整侧栏宽度"
            controls="app-sidebar"
            onCommit={setSidebarWidth}
          />
        ) : null}
      </div>
      <div className={s.mainSlot} aria-hidden={maximized ? true : undefined} inert={maximized ? true : undefined}>
        <ConnectionTargetNotice />
        {children}
        <ModelOnboardingDialog />
      </div>
      <div className={s.rightSlot} hidden={!rightPanelShown}>
        {rightPanelShown && !maximized ? (
          <ResizeHandle
            shellRef={shellRef}
            edge="left"
            cssVar="--shell-right-w"
            limits={RIGHT_PANEL_WIDTH}
            width={rightPanelWidth}
            label="调整右侧面板宽度"
            controls="app-right-panel"
            onCommit={setRightPanelWidth}
          />
        ) : null}
        <aside id="app-right-panel" className={s.rightHost} aria-label="右侧面板">
          {rightPanelLabel !== null ? <RightPanelFrame /> : null}
        </aside>
      </div>
    </div>
  );
}
