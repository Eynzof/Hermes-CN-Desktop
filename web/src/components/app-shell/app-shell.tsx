import type { ReactNode } from "react";
import { useAtom } from "jotai";
import { ChatSidebarCloseIcon, ChatSidebarOpenIcon } from "@hermes/icons";
import { IconButton } from "@hermes/shared-ui";
import { appSidebarVisibleAtom } from "@/stores/ui";
import { AppTopBar } from "./app-top-bar";
import { AppSidebar } from "./app-sidebar";
import { AppStatusBar } from "./app-status-bar";
import { ConnectionTargetNotice } from "./connection-target-notice";
import { useActiveTopTab } from "./use-active-top-tab";
import { ArchiveUndoToast } from "@/components/session-actions/archive-undo-toast";
import s from "./app-shell.module.css";

interface AppShellProps {
  children: ReactNode;
}

export function AppShell({ children }: AppShellProps) {
  const [sidebarVisible, setSidebarVisible] = useAtom(appSidebarVisibleAtom);
  const activeTab = useActiveTopTab();
  const isDualRail = activeTab === "workbench";
  const hideEntireSlot = !sidebarVisible && !isDualRail;
  const toggleLabel = sidebarVisible ? "隐藏左侧边栏" : "显示左侧边栏";

  return (
    <div
      className={s.shell}
      data-sidebar-layout={isDualRail ? "dual-rail" : "single"}
      data-sidebar-visible={sidebarVisible ? "true" : "false"}
    >
      <div className={s.topbarSlot}>
        <AppTopBar />
      </div>
      <div
        id="app-sidebar"
        className={s.sidebarSlot}
        aria-hidden={hideEntireSlot ? true : undefined}
        inert={hideEntireSlot ? true : undefined}
      >
        <AppSidebar paneCollapsed={!sidebarVisible} />
        {sidebarVisible ? (
          <IconButton
            className={s.sidebarToggle}
            variant="outline"
            size="xs"
            aria-label={toggleLabel}
            aria-controls="app-sidebar"
            aria-expanded="true"
            title={toggleLabel}
            onClick={() => setSidebarVisible(false)}
          >
            <ChatSidebarCloseIcon size={12} />
          </IconButton>
        ) : null}
      </div>
      <div className={s.mainSlot}>
        <ConnectionTargetNotice />
        {children}
        <ArchiveUndoToast />
      </div>
      <div className={s.statusbarSlot}>
        <AppStatusBar />
      </div>
      <IconButton
        className={s.sidebarRestoreButton}
        data-visible={sidebarVisible ? "false" : "true"}
        variant="outline"
        size="xs"
        aria-label="显示左侧边栏"
        aria-controls="app-sidebar"
        aria-expanded={sidebarVisible ? "true" : "false"}
        aria-hidden={sidebarVisible ? true : undefined}
        disabled={sidebarVisible}
        tabIndex={sidebarVisible ? -1 : 0}
        title="显示左侧边栏"
        onClick={() => setSidebarVisible(true)}
      >
        <ChatSidebarOpenIcon size={12} />
      </IconButton>
    </div>
  );
}
