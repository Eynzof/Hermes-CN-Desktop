import { lazy, Suspense, useEffect } from "react";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { terminalBridge } from "@/lib/terminal-bridge";
import {
  activeTerminalTabIdAtom,
  consoleRouteActiveAtom,
  createTabFromSessionInfo,
  globalTerminalDockMountedAtom,
  terminalActivatedAtom,
  terminalDockModeAtom,
  terminalTabsAtom,
} from "@/stores/terminal";
import s from "./global-terminal-dock.module.css";

// Strictly lazy-loaded so `@xterm/*` (vendor-terminal chunk) NEVER enters the startup bundle.
const LazyGlobalTerminalPane = lazy(() => import("./global-terminal-pane"));

export interface GlobalTerminalDockProps {
  embeddedFallback?: boolean;
}

export function GlobalTerminalDock({ embeddedFallback = false }: GlobalTerminalDockProps) {
  const [activated, setActivated] = useAtom(terminalActivatedAtom);
  const dockMode = useAtomValue(terminalDockModeAtom);
  const consoleRouteActive = useAtomValue(consoleRouteActiveAtom);
  const [tabs, setTabs] = useAtom(terminalTabsAtom);
  const setActiveTabId = useSetAtom(activeTerminalTabIdAtom);
  const setMounted = useSetAtom(globalTerminalDockMountedAtom);

  useEffect(() => {
    if (embeddedFallback) return;
    setMounted(true);
    return () => setMounted(false);
  }, [embeddedFallback, setMounted]);

  // Mark activated as soon as user opens drawer, maximizes, or visits /console.
  useEffect(() => {
    if (embeddedFallback || consoleRouteActive || dockMode !== "closed") {
      setActivated(true);
    }
  }, [consoleRouteActive, dockMode, embeddedFallback, setActivated]);

  // Lightweight background discovery (no xterm import): restores live session badge count
  // if Rust already owns surviving PTY sessions after a webview reload.
  useEffect(() => {
    if (embeddedFallback || tabs.length > 0 || !terminalBridge.isSupported()) return;
    let cancelled = false;
    void terminalBridge
      .list()
      .then((sessions) => {
        if (cancelled || sessions.length === 0) return;
        const restored = sessions.map(createTabFromSessionInfo);
        setTabs((prev) => (prev.length > 0 ? prev : restored));
        const active = restored.find((item) => item.status === "ready") ?? restored[restored.length - 1]!;
        setActiveTabId((prev) => prev ?? active.id);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [embeddedFallback, setActiveTabId, setTabs, tabs.length]);

  const shouldRender = embeddedFallback || activated || consoleRouteActive || dockMode !== "closed";
  if (!shouldRender) return null;

  return (
    <Suspense
      fallback={
        <div className={s.loadingPane} data-testid="terminal-loading-fallback">
          正在加载终端引擎…
        </div>
      }
    >
      <LazyGlobalTerminalPane embeddedFallback={embeddedFallback} />
    </Suspense>
  );
}
