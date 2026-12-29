import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router-dom";
import { getActiveQueryClient, subscribeActiveQueryClient } from "@/lib/query-client";
import {
  clearDemoExitingTarget,
  enterDemoMode,
  hasDemoUrlParam,
  isDemoRoutePath,
  registerDemoNavigate,
  stripDemoUrlParam,
  useDemoModeSnapshot,
} from "./flag";

/**
 * Provides the active TanStack QueryClient (`liveQueryClient` normally, or an
 * isolated `demoQueryClient` while Demo Mode is active). Stays ultra-thin and
 * imports zero fixtures or sandbox runtime code on cold start.
 */
export function DemoQueryClientProvider({ children }: { children: ReactNode }) {
  const client = useSyncExternalStore(
    subscribeActiveQueryClient,
    getActiveQueryClient,
    getActiveQueryClient,
  );
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/**
 * Bridges React Router `navigate` into `demo/flag`, triggers `?demo=1` entry
 * lazily on demand, and remounts `<App />` with an isolated `key` on enter /
 * reset / exit so live and demo runtimes never share component state.
 *
 * - On cold `?demo=1` startup, synchronously latches before rendering so
 *   `<App key="live" />` is NEVER mounted before Demo Mode activates.
 * - On exit, React Router v7 runs `navigate()` inside `startTransition()`
 *   (TransitionLane) while `useSyncExternalStore` commits on SyncLane; we hold
 *   off mounting `<App key="live" />` until React Router actually commits the
 *   non-demo target route, preventing `/api/sessions/demo-*` leaks to live Core.
 */
export function DemoModeRouterHost({ renderApp }: { renderApp: (remountKey: string) => ReactNode }) {
  const snapshot = useDemoModeSnapshot();
  const navigate = useNavigate();
  const location = useLocation();
  const autoEnteredRef = useRef(false);
  const [urlDemoPending, setUrlDemoPending] = useState(
    () => !snapshot.active && (hasDemoUrlParam({ search: location.search, hash: "" }) || hasDemoUrlParam()),
  );

  useEffect(() => {
    registerDemoNavigate(navigate);
    return () => registerDemoNavigate(null);
  }, [navigate]);

  const urlHasDemoNow =
    !snapshot.active &&
    !autoEnteredRef.current &&
    (hasDemoUrlParam({ search: location.search, hash: "" }) || hasDemoUrlParam());

  const currentFullPath = `${location.pathname || "/"}${location.search || ""}`;
  const onDemoRoute = isDemoRoutePath(location.pathname);
  const waitingForExitRoute =
    !snapshot.active &&
    !urlDemoPending &&
    !urlHasDemoNow &&
    (onDemoRoute ||
      (snapshot.exitingTargetPath !== null && currentFullPath !== snapshot.exitingTargetPath));

  useEffect(() => {
    if (autoEnteredRef.current || snapshot.active || snapshot.entering) return;
    const searchHasDemo = hasDemoUrlParam({ search: location.search, hash: "" });
    const windowHasDemo = hasDemoUrlParam();
    if (!searchHasDemo && !windowHasDemo) {
      setUrlDemoPending(false);
      return;
    }
    autoEnteredRef.current = true;
    setUrlDemoPending(true);
    const params = new URLSearchParams(location.search);
    params.delete("demo");
    const cleanSearch = params.toString();
    const returnPath = `${location.pathname || "/"}${cleanSearch ? `?${cleanSearch}` : ""}`;
    stripDemoUrlParam();
    void enterDemoMode({
      returnPath: returnPath === "/guide" ? "/guide" : "/",
      enteredFromGuide: location.pathname === "/guide",
      hadConfiguredModel: false,
      navigate,
    })
      .catch(() => undefined)
      .finally(() => {
        setUrlDemoPending(false);
      });
  }, [location.pathname, location.search, navigate, snapshot.active, snapshot.entering]);

  useEffect(() => {
    if (snapshot.active) return;
    if (waitingForExitRoute) {
      const target = snapshot.exitingTargetPath || "/";
      if (currentFullPath !== target) {
        navigate(target, { replace: true });
      }
      return;
    }
    if (snapshot.exitingTargetPath !== null) {
      clearDemoExitingTarget();
    }
  }, [currentFullPath, navigate, snapshot.active, snapshot.exitingTargetPath, waitingForExitRoute]);

  if (!snapshot.active && (urlDemoPending || urlHasDemoNow || waitingForExitRoute)) {
    return (
      <div
        data-testid="demo-loading-shell"
        role="status"
        aria-live="polite"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          height: "100vh",
          background: "var(--h-bg-app)",
          color: "var(--h-text-2)",
          fontSize: "12px",
        }}
      >
        {waitingForExitRoute ? "正在返回工作台…" : "正在载入离线演示环境…"}
      </div>
    );
  }

  const remountKey = snapshot.active ? `demo-${snapshot.resetEpoch}` : "live";
  return <>{renderApp(remountKey)}</>;
}
