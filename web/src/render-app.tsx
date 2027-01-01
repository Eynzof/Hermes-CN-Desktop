import { FeedbackHost } from "./components/feedback/feedback-modal";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, HashRouter } from "react-router-dom";
import { Provider as JotaiProvider, getDefaultStore } from "jotai";
import { DEFAULT_THEME_CONFIG, applyPlatformToDOM, applyThemeToDOM, normalizeThemeConfig, themeAtom, type ThemeConfig } from "@hermes/shared-ui";
import { DemoModeRouterHost, DemoQueryClientProvider } from "./demo/demo-mode-root";
import { hasDemoUrlParam, isDemoEmbedMode, isWebDemoBuild } from "./demo/flag";
import { runtime } from "./lib/runtime";
import { installAppVisibility } from "./lib/app-visibility";
import { installDebugCapture } from "./lib/debug-install";
import { installDiscreteWheelSmoother } from "./lib/discrete-wheel-smoother";
import { installExternalLinkHandling } from "./lib/external-links";
import { startFloatingScrollbars } from "./lib/floating-scrollbars";
import { initUiStore, readUiValue } from "./lib/ui-store";
import { ErrorBoundary } from "./components/error-boundary";
import { ConfirmProvider } from "./lib/use-confirm";
import type { BootstrapOverlay } from "./lib/tauri-bridge-parts/bootstrap-overlay";
import { markUiStoreReady, markAppImportStart, markAppImported, finishStartup } from "./lib/startup-perf";
import { recordPerf } from "./lib/telemetry-perf";
import { onFirstScreen } from "./lib/first-paint";
import { preloadRoute } from "./lib/route-preload";

applyPlatformToDOM(runtime.platform);
startFloatingScrollbars();

async function fetchDevToken() {
  // Native traffic uses IPC tickets. Only Vite serves the dev token route.
  // Gateway-served Webapp authenticates via
  // HttpOnly cookies or one-use launch handoff, never `/__hermes_token`.
  if ((runtime.platform === "tauri" && !import.meta.env.DEV)
    || window.__HERMES_RUNTIME__?.sessionToken || runtime.isGatewayWebapp()) return;
  // Web dev: always re-fetch. Dashboard regenerates _SESSION_TOKEN on every
  // restart, and HMR doesn't reset `window`, so a previously-cached token
  // would silently go stale and the next /api/ws upgrade would close 4401.
  // Forcing a fetch on every bootstrap costs one HTTP round-trip and removes
  // the "dashboard restart → hard-refresh required" footgun.
  try {
    const { fetchDevSessionToken } = await import("./lib/transport");
    const token = await fetchDevSessionToken();
    if (token) window.__HERMES_SESSION_TOKEN__ = token;
  } catch {}
}

export async function renderApp(overlay?: BootstrapOverlay) {
  if (!window.__TAURI_INTERNALS__ && !window.__HERMES_RUNTIME__) {
    const { installBrowserCompanionRuntime } = await import("./lib/browser-companion");
    await installBrowserCompanionRuntime();
  }

  overlay?.update("workspace", runtime.getGuideState() === "pending"
    ? "恢复界面设置，打开初始设置向导"
    : !runtime.isBackendReady() ? "恢复界面设置，打开连接管理" : "");
  installExternalLinkHandling();
  await Promise.all([initUiStore().then(markUiStoreReady), installExitListener()]);

  const urlThemeParam =
    typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("theme") : null;
  const initialTheme = normalizeThemeConfig({
    ...readUiValue<Partial<ThemeConfig>>("hermes-theme", DEFAULT_THEME_CONFIG),
    ...(urlThemeParam === "dark"
      ? { theme: "dark-modern" }
      : urlThemeParam === "light"
        ? { theme: "light-modern" }
        : {}),
  });
  applyThemeToDOM(initialTheme);
  // Seed the shared jotai store so `useTheme()` (and the appearance controls)
  // start from the persisted theme/density/scale instead of the defaults.
  // Imperative gateway reconnects and transport profile lookups use this same
  // store. A separate Provider store leaves the rendered session on its old ID.
  const jotaiStore = getDefaultStore();
  jotaiStore.set(themeAtom, initialTheme);

  if (!hasDemoUrlParam() && !isWebDemoBuild()) {
    await fetchDevToken();
  }
  // Pause every poll while the window is hidden (P0-6). Must run before any
  // query mounts so TanStack's refetchInterval follows it from the start.
  installAppVisibility();
  installDebugCapture();
  installDiscreteWheelSmoother();

  // Do not evaluate persisted atoms before initUiStore. Once hydrated,
  // start the default route and its shell in parallel with the store modules.
  if (overlay && runtime.isBackendReady() && runtime.getGuideState() !== "pending"
    && !hasDemoUrlParam() && !isWebDemoBuild() && ["", "#", "#/"].includes(location.hash)) {
    preloadRoute("/");
  }
  markAppImportStart();
  const [{ App }, { hydratePersistedUiAtoms }, { hydratePersistedChatAtoms }] = await Promise.all([
    import("./app").then(mod => { markAppImported(); return mod; }), import("./stores/ui"), import("./stores/chat"),
  ]);
  hydratePersistedUiAtoms(jotaiStore);
  hydratePersistedChatAtoms(jotaiStore);

  // Relative Vite build (`base: "./"`) under Core's strict CSP (`base-uri 'none'`)
  // must use HashRouter on the gateway-served Webapp surface and static web-demo
  // embeds so nested routes & reloads keep resolving `./assets/*` reliably.
  const Router =
    isWebDemoBuild() || isDemoEmbedMode() || runtime.platform !== "web" || runtime.isGatewayWebapp()
      ? HashRouter
      : BrowserRouter;

  const root = document.getElementById("root")!;
  createRoot(root).render(
    <StrictMode>
      <FeedbackHost />
      <ErrorBoundary>
        <DemoQueryClientProvider>
          <JotaiProvider store={jotaiStore}>
            <ConfirmProvider>
              <Router>
                <DemoModeRouterHost renderApp={(remountKey) => <App key={remountKey} />} />
              </Router>
            </ConfirmProvider>
          </JotaiProvider>
        </DemoQueryClientProvider>
      </ErrorBoundary>
    </StrictMode>
  );

  if (overlay) onFirstScreen(root, () => {
    overlay.complete();
    finishStartup(recordPerf, !runtime.isBackendReady());
  });

  if (runtime.platform === "tauri") {
    void import("./lib/memory-watchdog-host").then(({ installMemoryWatchdogHost }) => {
      const stop = installMemoryWatchdogHost();
      import.meta.hot?.dispose(stop);
    }).catch((error) => console.warn("Memory monitoring unavailable", error));
  }
}

async function installExitListener() {
  if (runtime.platform !== "tauri") return;
  try {
    const { installExitFlushHost } = await import("./lib/exit-flush-host");
    const stop = await installExitFlushHost();
    import.meta.hot?.dispose(stop);
  } catch (error) {
    console.warn("Exit listener unavailable", error);
  }
}
