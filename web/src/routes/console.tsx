import { useContext, useEffect, useMemo, useRef } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { QueryClientContext } from "@tanstack/react-query";
import { useLocation } from "react-router-dom";
import type { StatusResponse } from "@hermes/protocol";
import { GlobalTerminalDock } from "@/components/console/global-terminal-dock";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { onWindowDragMouseDown } from "@/lib/window-drag";
import {
  activeTerminalTabIdAtom,
  consoleRouteActiveAtom,
  pendingTerminalLaunchAtom,
  terminalActivatedAtom,
  terminalAliveCountAtom,
  terminalTabsAtom,
  type TerminalPurpose,
} from "@/stores/terminal";
import s from "./console.module.css";

function parseRunPurpose(search: string): TerminalPurpose | null {
  const params = new URLSearchParams(search);
  const run = params.get("run") ?? params.get("command") ?? "";
  if (["gateway-setup", "gatewaySetup", "gateway_setup"].includes(run)) return "gatewaySetup";
  if (["gateway-status", "gatewayStatus", "gateway_status"].includes(run)) return "gatewayStatus";
  return null;
}

export function ConsoleRoute() {
  const location = useLocation();
  const queryClient = useContext(QueryClientContext);
  const activeProfile = useActiveProfileName();
  const lastLaunchSearchRef = useRef<string | null>(null);

  const aliveCount = useAtomValue(terminalAliveCountAtom);
  const tabs = useAtomValue(terminalTabsAtom);
  const activeTabId = useAtomValue(activeTerminalTabIdAtom);
  const setConsoleActive = useSetAtom(consoleRouteActiveAtom);
  const setActivated = useSetAtom(terminalActivatedAtom);
  const setPendingLaunch = useSetAtom(pendingTerminalLaunchAtom);

  const deepLinkPurpose = useMemo(() => parseRunPurpose(location.search), [location.search]);

  useEffect(() => {
    setActivated(true);
    setConsoleActive(true);
    return () => {
      // Never terminate any PTY process when leaving /console.
      setConsoleActive(false);
    };
  }, [setActivated, setConsoleActive]);

  useEffect(() => {
    if (!deepLinkPurpose) return;
    const key = `${location.pathname}${location.search}`;
    if (lastLaunchSearchRef.current === key) return;
    lastLaunchSearchRef.current = key;
    setPendingLaunch({ purpose: deepLinkPurpose, nonce: Date.now() });
  }, [deepLinkPurpose, location.pathname, location.search, setPendingLaunch]);

  const activeTab = useMemo(
    () => tabs.find((tab) => tab.id === activeTabId) ?? tabs[0] ?? null,
    [activeTabId, tabs],
  );

  const cachedStatus = queryClient?.getQueryData<StatusResponse>(["status", activeProfile]);
  const fallbackHomePath = cachedStatus?.hermes_home ?? null;

  const statusMeta = useMemo(() => {
    if (activeTab?.status === "unsupported") {
      return { tone: "warn" as const, label: "仅桌面端可用" };
    }
    if (activeTab?.status === "error") {
      return { tone: "error" as const, label: "终端连接异常" };
    }
    if (activeTab?.status === "closed") {
      return { tone: "warn" as const, label: "会话已结束" };
    }
    if (activeTab?.status === "ready") {
      if (activeTab.hermesReady === false) {
        return { tone: "warn" as const, label: "未检测到内置 Hermes" };
      }
      return { tone: "ok" as const, label: "Hermes 已就绪" };
    }
    if (!activeTab && aliveCount > 0) {
      return { tone: "ok" as const, label: "Hermes 已就绪" };
    }
    return { tone: "neutral" as const, label: "终端准备中" };
  }, [activeTab, aliveCount]);

  return (
    <main className={s.page} data-testid="console-route">
      <header
        className={s.topBar}
        data-window-drag
        onMouseDown={onWindowDragMouseDown}
      >
        <div className={s.topBarInner}>
          <h1 className={s.pageTitle}>命令行</h1>
          <span
            className={s.statusPill}
            data-tone={statusMeta.tone}
            data-testid="console-status-pill"
          >
            <span className={s.statusDot} aria-hidden="true" />
            <span>{statusMeta.label}</span>
          </span>
        </div>
      </header>

      <div className={s.consoleHost} data-testid="console-route-host">
        <GlobalTerminalDock variant="console" fallbackHomePath={fallbackHomePath} />
      </div>
    </main>
  );
}
