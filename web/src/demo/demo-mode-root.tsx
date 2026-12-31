import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router-dom";
import { getActiveQueryClient, subscribeActiveQueryClient } from "@/lib/query-client";
import {
  clearDemoExitingTarget,
  enterDemoMode,
  hasDemoUrlParam,
  isDemoEmbedMode,
  isDemoRoutePath,
  isWebDemoBuild,
  normalizeDemoExitPath,
  registerDemoNavigate,
  stripDemoUrlParam,
  useDemoModeSnapshot,
} from "./flag";
import { postDemoEmbedState } from "./embed-bridge";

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

  useEffect(() => {
    if (!snapshot.active) return;
    if (!isDemoEmbedMode() && !isWebDemoBuild()) return;
    const full = `${location.pathname || "/"}${location.search || ""}`;
    postDemoEmbedState("hermes-demo:state", full);
  }, [location.pathname, location.search, snapshot.active]);

  const urlHasDemoNow =
    !snapshot.active &&
    !autoEnteredRef.current &&
    (hasDemoUrlParam({ search: location.search, hash: "" }) || hasDemoUrlParam());

  const currentFullPath = `${location.pathname || "/"}${location.search === "?" ? "" : location.search || ""}${location.hash === "#" ? "" : location.hash || ""}`;
  const onDemoRoute = isDemoRoutePath(location.pathname);
  const normalizedTarget =
    snapshot.exitingTargetPath !== null ? normalizeDemoExitPath(snapshot.exitingTargetPath) : null;
  const waitingForExitRoute =
    !snapshot.active &&
    !urlDemoPending &&
    !urlHasDemoNow &&
    (Boolean(snapshot.exiting) || onDemoRoute || (normalizedTarget !== null && currentFullPath !== normalizedTarget));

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
    const returnPath = normalizeDemoExitPath(
      `${location.pathname || "/"}${location.search || ""}${location.hash || ""}`,
    );
    stripDemoUrlParam();
    void enterDemoMode({
      returnPath: location.pathname === "/guide" ? returnPath : "/",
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
    if (snapshot.active || snapshot.exiting) return;
    if (waitingForExitRoute) {
      const target = normalizedTarget || "/";
      if (currentFullPath !== target) {
        navigate(target, { replace: true });
      }
      return;
    }
    if (snapshot.exitingTargetPath !== null) {
      clearDemoExitingTarget();
    }
  }, [
    currentFullPath,
    navigate,
    normalizedTarget,
    snapshot.active,
    snapshot.exiting,
    snapshot.exitingTargetPath,
    waitingForExitRoute,
  ]);

  if (!snapshot.active && (urlDemoPending || urlHasDemoNow || waitingForExitRoute)) {
    const returning = window.__HERMES_RUNTIME__?.backendReady === false ? "正在返回 PE 模式…" : "正在返回工作台…";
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
        {waitingForExitRoute ? returning : "正在载入离线演示环境…"}
      </div>
    );
  }

  const remountKey = snapshot.active ? `demo-${snapshot.resetEpoch}` : "live";
  return <>{renderApp(remountKey)}</>;
}
