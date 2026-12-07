import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { unstable_HistoryRouter as HistoryRouter } from "react-router-dom";
import { Provider as JotaiProvider, getDefaultStore } from "jotai";
import { QueryClientProvider } from "@tanstack/react-query";
import { DEFAULT_THEME_CONFIG, applyPlatformToDOM, applyThemeToDOM, normalizeThemeConfig, themeAtom, type ThemeConfig } from "@hermes/shared-ui";
import { queryClient } from "./lib/query-client";
import { applyHostOSToDOM, runtime } from "./lib/runtime";
import { installAppVisibility } from "./lib/app-visibility";
import { installDebugCapture } from "./lib/debug-install";
import { installExternalLinkHandling } from "./lib/external-links";
import { initUiStore, readUiValue } from "./lib/ui-store";
import { ErrorBoundary } from "./components/error-boundary";
import { createAppHistory } from "./lib/app-history";
import { ConfirmProvider } from "./lib/use-confirm";
import "./styles/global.css";

applyPlatformToDOM(runtime.platform);
applyHostOSToDOM();

async function fetchDevToken() {
  // Desktop runtime injects sessionToken directly and never rotates it within
  // a process — short-circuit there.
  if (window.__HERMES_RUNTIME__?.sessionToken) return;
  // Web dev: always re-fetch. Dashboard regenerates _SESSION_TOKEN on every
  // restart, and HMR doesn't reset `window`, so a previously-cached token
  // would silently go stale and the next /api/ws upgrade would close 4401.
  // Forcing a fetch on every bootstrap costs one HTTP round-trip and removes
  // the "dashboard restart → hard-refresh required" footgun.
  try {
    const res = await fetch("/__hermes_token");
    if (res.ok) {
      const { token } = await res.json();
      if (token) (window as any).__HERMES_SESSION_TOKEN__ = token;
    }
  } catch {}
}

async function bootstrap() {
  if (!window.__TAURI_INTERNALS__ && !window.__HERMES_RUNTIME__) {
    const { installBrowserCompanionRuntime } = await import("./lib/browser-companion");
    await installBrowserCompanionRuntime();
  }

  if (window.__TAURI_INTERNALS__ && !window.__HERMES_RUNTIME__) {
    const { installTauriBridge } = await import("./lib/tauri-bridge");
    await installTauriBridge();
  }

  installExternalLinkHandling();
  await initUiStore();

  const initialTheme = normalizeThemeConfig(readUiValue<Partial<ThemeConfig>>("hermes-theme", DEFAULT_THEME_CONFIG));
  applyThemeToDOM(initialTheme);
  // Seed the shared jotai store so `useTheme()` (and the appearance controls)
  // start from the persisted theme/density/scale instead of the defaults.
  // Imperative gateway reconnects and transport profile lookups use this same
  // store. A separate Provider store leaves the rendered session on its old ID.
  const jotaiStore = getDefaultStore();
  jotaiStore.set(themeAtom, initialTheme);

  await fetchDevToken();
  // Pause every poll while the window is hidden (P0-6). Must run before any
  // query mounts so TanStack's refetchInterval follows it from the start.
  installAppVisibility();
  installDebugCapture();

  const [{ App, routeChunkFor }, { installRoutePrefetchers }] = await Promise.all([
    import("./app"),
    import("./lib/route-prefetchers"),
  ]);
  // Hydrate persisted atoms after UI store is initialized and App modules
  // are loaded. This is a safety net: in the normal flow, atoms are created
  // by the dynamic import above — after initUiStore() — so kvCache is already
  // populated and atoms get correct values. But if any code path imports
  // stores/ui before initUiStore() completes (module-import race), this
  // re-reads all persisted values from kvCache and updates the atoms.
  const { hydratePersistedUiAtoms, activeProfileAtom, activeSessionIdAtom } = await import("./stores/ui");
  hydratePersistedUiAtoms(jotaiStore);
  // Hydrate chat atoms (gwSessionIdAtom) from the same populated kvCache
  const { hydratePersistedChatAtoms } = await import("./stores/chat");
  hydratePersistedChatAtoms(jotaiStore);

  // Presses start the target route's chunk + first query and keep the old
  // screen until they land (max 300ms) — see lib/route-hold.ts.
  installRoutePrefetchers({
    queryClient,
    activeProfile: () => jotaiStore.get(activeProfileAtom),
    activeSessionId: () => jotaiStore.get(activeSessionIdAtom),
    routeChunk: routeChunkFor,
  });
  const history = createAppHistory(runtime.platform);

  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <ErrorBoundary>
        <QueryClientProvider client={queryClient}>
          <JotaiProvider store={jotaiStore}>
            <ConfirmProvider>
              <HistoryRouter history={history}>
                <App />
              </HistoryRouter>
            </ConfirmProvider>
          </JotaiProvider>
        </QueryClientProvider>
      </ErrorBoundary>
    </StrictMode>
  );
}

void bootstrap();
