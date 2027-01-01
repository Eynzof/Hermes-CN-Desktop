import { createContext, Suspense, useContext, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { isAppVisible } from "./app-visibility";
import { onFirstScreen } from "./first-paint";
import { routeKeyForPath } from "./route-preload";
import { startPerfTimer } from "./telemetry-perf";
import { ROUTE_SCOPES } from "./telemetry-perf-contract";
import { notePerfActivity } from "./telemetry-perf-probes";

export function perfRouteScope(pathname: string): string {
  if (pathname === "/plugins") return "plugins";
  const key = routeKeyForPath(pathname);
  switch (key) {
    case "imOnboarding": return "im_onboarding";
    case "groupRoom": return "groups";
    case "projectDetail": return "projects";
    case "modelsAuxiliary": case "modelsContext": case "modelsMoa": return "models";
    case "externalMemory": case "memoryBridge": return "memory";
    default: return key && ROUTE_SCOPES.includes(key) ? key : "other";
  }
}

function once(finish: (() => void) | undefined) {
  if (!finish) return;
  return () => {
    if (isAppVisible()) finish?.();
    finish = undefined;
  };
}

const ChatOpen = createContext<(() => void) | undefined>(undefined);

// Start above Suspense. Wait for all route fallbacks (including nested wiki
// and extension boundaries) to disappear, then measure on the next paint.
export function PerfNavigation({ children, fallback }: { children: ReactNode; fallback?: ReactNode }) {
  const { pathname } = useLocation();
  const wasDetail = useRef(false);
  const timer = useMemo(() => {
    const scope = perfRouteScope(pathname);
    const detail = scope === "detail";
    const route = once(startPerfTimer("route_load_ms", scope));
    const chat = detail ? once(startPerfTimer("chat_open_ms", wasDetail.current ? "switch" : "first_open")) : undefined;
    return { detail, route, chat };
  }, [pathname]);

  useLayoutEffect(() => {
    wasDetail.current = timer.detail;
    if (!timer.route || !isAppVisible() || typeof requestAnimationFrame !== "function") return;
    notePerfActivity();
    let frame: number | undefined;
    const root = document.getElementById("root");
    const schedule = () => { frame = requestAnimationFrame(timer.route!); };
    const stop = root ? onFirstScreen(root, schedule) : schedule();
    return () => {
      stop?.();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [timer]);

  return (
    <ChatOpen.Provider value={timer.chat}>
      <Suspense fallback={fallback}>{children}</Suspense>
    </ChatOpen.Provider>
  );
}

export function useChatOpenPerf(ready: boolean): void {
  const finish = useContext(ChatOpen);
  useLayoutEffect(() => {
    if (!ready || !finish || typeof requestAnimationFrame !== "function") return;
    const frame = requestAnimationFrame(finish);
    return () => cancelAnimationFrame(frame);
  }, [ready, finish]);
}
