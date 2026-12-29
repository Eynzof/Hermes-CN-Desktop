import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router-dom";
import { getActiveQueryClient, subscribeActiveQueryClient } from "@/lib/query-client";
import {
  enterDemoMode,
  hasDemoUrlParam,
  registerDemoNavigate,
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
 */
export function DemoModeRouterHost({ renderApp }: { renderApp: (remountKey: string) => ReactNode }) {
  const snapshot = useDemoModeSnapshot();
  const navigate = useNavigate();
  const location = useLocation();
  const autoEnteredRef = useRef(false);

  useEffect(() => {
    registerDemoNavigate(navigate);
    return () => registerDemoNavigate(null);
  }, [navigate]);

  useEffect(() => {
    if (autoEnteredRef.current || snapshot.active || snapshot.entering) return;
    const searchHasDemo = hasDemoUrlParam({ search: location.search, hash: "" });
    const windowHasDemo = hasDemoUrlParam();
    if (!searchHasDemo && !windowHasDemo) return;
    autoEnteredRef.current = true;
    const params = new URLSearchParams(location.search);
    params.delete("demo");
    const cleanSearch = params.toString();
    const returnPath = `${location.pathname || "/"}${cleanSearch ? `?${cleanSearch}` : ""}`;
    void enterDemoMode({
      returnPath: returnPath === "/guide" ? "/guide" : "/",
      enteredFromGuide: location.pathname === "/guide",
      hadConfiguredModel: false,
      navigate,
    });
  }, [location.pathname, location.search, navigate, snapshot.active, snapshot.entering]);

  const remountKey = snapshot.active ? `demo-${snapshot.resetEpoch}` : "live";
  return <>{renderApp(remountKey)}</>;
}
