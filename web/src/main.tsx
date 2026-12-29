import { FeedbackHost } from "./components/feedback/feedback-modal";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, HashRouter } from "react-router-dom";
import { Provider as JotaiProvider, getDefaultStore } from "jotai";
import { DEFAULT_THEME_CONFIG, applyPlatformToDOM, applyThemeToDOM, normalizeThemeConfig, themeAtom, type ThemeConfig } from "@hermes/shared-ui";
import { DemoModeRouterHost, DemoQueryClientProvider } from "./demo/demo-mode-root";
import { hasDemoUrlParam } from "./demo/flag";
import { applyHostOSToDOM, runtime } from "./lib/runtime";
import { installAppVisibility } from "./lib/app-visibility";
import { installDebugCapture } from "./lib/debug-install";
import { installDiscreteWheelSmoother } from "./lib/discrete-wheel-smoother";
import { installExternalLinkHandling } from "./lib/external-links";
import { startFloatingScrollbars } from "./lib/floating-scrollbars";
import { initUiStore, readUiValue } from "./lib/ui-store";
import { ErrorBoundary } from "./components/error-boundary";
import { ConfirmProvider } from "./lib/use-confirm";
import "./styles/global.css";

applyPlatformToDOM(runtime.platform);
applyHostOSToDOM();
startFloatingScrollbars();

async function fetchDevToken() {
  // Desktop runtime injects sessionToken directly and never rotates it within
  // a process — short-circuit there. Gateway-served Webapp authenticates via
  // HttpOnly cookies or one-use launch handoff, never `/__hermes_token`.
  if (window.__HERMES_RUNTIME__?.sessionToken || runtime.isGatewayWebapp()) return;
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
  if (runtime.platform === "tauri") {
    try {
      const { installExitFlushHost } = await import("./lib/exit-flush-host");
      const stop = await installExitFlushHost();
      import.meta.hot?.dispose(stop);
    } catch (error) {
      console.warn("Exit listener unavailable", error);
    }
  }

  const initialTheme = normalizeThemeConfig(readUiValue<Partial<ThemeConfig>>("hermes-theme", DEFAULT_THEME_CONFIG));
  applyThemeToDOM(initialTheme);
  // Seed the shared jotai store so `useTheme()` (and the appearance controls)
  // start from the persisted theme/density/scale instead of the defaults.
  // Imperative gateway reconnects and transport profile lookups use this same
  // store. A separate Provider store leaves the rendered session on its old ID.
  const jotaiStore = getDefaultStore();
  jotaiStore.set(themeAtom, initialTheme);

  if (!hasDemoUrlParam()) {
    await fetchDevToken();
  }
  // Pause every poll while the window is hidden (P0-6). Must run before any
  // query mounts so TanStack's refetchInterval follows it from the start.
  installAppVisibility();
  installDebugCapture();
  installDiscreteWheelSmoother();

  const { App } = await import("./app");
  // Hydrate persisted atoms after UI store is initialized and App modules
  // are loaded. This is a safety net: in the normal flow, atoms are created
  // by the dynamic import above — after initUiStore() — so kvCache is already
  // populated and atoms get correct values. But if any code path imports
  // stores/ui before initUiStore() completes (module-import race), this
  // re-reads all persisted values from kvCache and updates the atoms.
  const { hydratePersistedUiAtoms } = await import("./stores/ui");
  hydratePersistedUiAtoms(jotaiStore);
  // Hydrate chat atoms (gwSessionIdAtom) from the same populated kvCache
  const { hydratePersistedChatAtoms } = await import("./stores/chat");
  hydratePersistedChatAtoms(jotaiStore);

  // Relative Vite build (`base: "./"`) under Core's strict CSP (`base-uri 'none'`)
  // must use HashRouter on the gateway-served Webapp surface so nested reloads keep
  // resolving `./assets/*` reliably.
  const Router = runtime.platform !== "web" || runtime.isGatewayWebapp() ? HashRouter : BrowserRouter;

  createRoot(document.getElementById("root")!).render(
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

  if (runtime.platform === "tauri") {
    void import("./lib/memory-watchdog-host").then(({ installMemoryWatchdogHost }) => {
      const stop = installMemoryWatchdogHost();
      import.meta.hot?.dispose(stop);
    }).catch((error) => console.warn("Memory monitoring unavailable", error));
  }
}

function renderBootstrapError(error: unknown): void {
  const root = document.getElementById("root");
  if (!root) return;
  const detail = error instanceof Error ? error.message : String(error);
  root.replaceChildren();
  const wrapper = document.createElement("div");
  wrapper.style.cssText =
    "display:flex;align-items:center;justify-content:center;height:100vh;padding:24px;font-family:var(--h-font-ui,system-ui,sans-serif);background:var(--h-bg-app,#f4f4f3);color:var(--h-text,#171716);";
  const card = document.createElement("div");
  card.style.cssText =
    "max-width:440px;width:100%;padding:24px;border-radius:10px;background:var(--h-bg-pane,#fff);border:1px solid var(--h-line,rgba(0,0,0,0.12));";
  const title = document.createElement("h2");
  title.textContent = "界面启动失败";
  title.style.cssText = "margin:0 0 8px;font-size:16px;font-weight:600;";
  const msg = document.createElement("p");
  msg.textContent = detail || "未知错误，请尝试重新加载界面。";
  msg.style.cssText = "margin:0 0 16px;font-size:12.5px;line-height:1.6;color:var(--h-text-2,#3f3f3d);word-break:break-word;";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.textContent = "重新加载";
  btn.style.cssText =
    "height:32px;padding:0 16px;border-radius:6px;border:none;background:var(--h-accent,#171716);color:var(--h-accent-contrast,#fff);font-size:12px;cursor:pointer;";
  btn.addEventListener("click", () => window.location.reload());
  card.append(title, msg, btn);
  if (window.__TAURI_INTERNALS__ && !hasDemoUrlParam()) {
    const local = document.createElement("button");
    local.type = "button";
    local.style.cssText = btn.style.cssText;
    local.style.marginInlineStart = "8px";
    local.textContent = "导出诊断信息";
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    status.style.overflowWrap = "anywhere";
    local.addEventListener("click", async () => {
      local.disabled = true;
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        const result = await invoke<{ zipPath: string }>("export_debug_bundle", { input: null });
        status.textContent = "诊断包已保存到 " + result.zipPath;
      } catch {
        status.textContent = "导出失败，请重试或重新加载。";
      } finally {
        local.disabled = false;
      }
    });
    card.append(local, status);
  }
  wrapper.append(card);
  root.append(wrapper);
}

void bootstrap().catch((error) => {
  console.error("Hermes Desktop bootstrap failed:", error);
  renderBootstrapError(error);
});
