import { lazy, Suspense, useEffect } from "react";
import { useAtom, useAtomValue, useSetAtom, useStore } from "jotai";
import {
  consoleRouteActiveAtom,
  globalTerminalDockMountedAtom,
  runColdTerminalDiscoveryOnce,
  terminalActivatedAtom,
  terminalDockModeAtom,
} from "@/stores/terminal";
import s from "./global-terminal-dock.module.css";

// Strictly lazy-loaded so `@xterm/*` (vendor-terminal chunk) NEVER enters the startup bundle.
const LazyGlobalTerminalPane = lazy(() => import("./global-terminal-pane"));

export interface GlobalTerminalDockProps {
  embeddedFallback?: boolean;
}

export function GlobalTerminalDock({ embeddedFallback = false }: GlobalTerminalDockProps) {
  const store = useStore();
  const [activated, setActivated] = useAtom(terminalActivatedAtom);
  const dockMode = useAtomValue(terminalDockModeAtom);
  const consoleRouteActive = useAtomValue(consoleRouteActiveAtom);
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

  // Single-shot cold-start discovery (no xterm import): restores surviving Rust PTY
  // sessions once after a webview reload, and NEVER re-runs when closing the last tab.
  useEffect(() => {
    if (embeddedFallback) return;
    runColdTerminalDiscoveryOnce(store);
  }, [embeddedFallback, store]);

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
