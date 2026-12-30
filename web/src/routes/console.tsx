import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { useLocation } from "react-router-dom";
import { DiagnosticsTabs } from "@/components/app-shell/advanced-hub-tabs";
import { GlobalTerminalDock } from "@/components/console/global-terminal-dock";
import { TopBar } from "@/components/top-bar/top-bar";
import {
  consoleHostTopAtom,
  consoleRouteActiveAtom,
  globalTerminalDockMountedAtom,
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
  const hostRef = useRef<HTMLDivElement | null>(null);
  const lastLaunchSearchRef = useRef<string | null>(null);

  const dockMounted = useAtomValue(globalTerminalDockMountedAtom);
  const aliveCount = useAtomValue(terminalAliveCountAtom);
  const tabs = useAtomValue(terminalTabsAtom);
  const setConsoleActive = useSetAtom(consoleRouteActiveAtom);
  const setConsoleHostTop = useSetAtom(consoleHostTopAtom);
  const setActivated = useSetAtom(terminalActivatedAtom);
  const setPendingLaunch = useSetAtom(pendingTerminalLaunchAtom);

  const deepLinkPurpose = useMemo(() => parseRunPurpose(location.search), [location.search]);

  useEffect(() => {
    setActivated(true);
    setConsoleActive(true);
    return () => {
      // Never terminate any PTY process when leaving /console — only relinquish route mode.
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

  // Keep the persistent root terminal dock aligned cleanly below TopBar + DiagnosticsTabs
  // without reparenting the xterm DOM tree.
  useLayoutEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const measure = () => {
      const mainSlot = el.closest('[data-testid="app-shell-main-slot"]') ?? el.parentElement;
      if (!mainSlot) return;
      const top = Math.max(0, Math.round(el.getBoundingClientRect().top - mainSlot.getBoundingClientRect().top));
      if (top > 0) setConsoleHostTop(top);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [setConsoleHostTop]);

  const subtitle = useMemo(() => {
    if (aliveCount > 0) return `${aliveCount} 个终端运行中 · 切页保持连接`;
    if (tabs.length > 0) return "终端会话已暂停";
    return "全局持久终端";
  }, [aliveCount, tabs.length]);

  return (
    <main className={s.page} data-testid="console-route">
      <TopBar title="命令行" sub={subtitle} />
      <DiagnosticsTabs active="console" />
      <div
        ref={hostRef}
        className={s.consoleHost}
        data-testid="console-route-host"
      >
        {!dockMounted ? <GlobalTerminalDock embeddedFallback /> : null}
      </div>
    </main>
  );
}
