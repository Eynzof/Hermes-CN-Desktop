import { applyHostOSToDOM } from "./lib/host-os";
import { showBootstrapOverlay, showBrowserBootstrapError } from "./lib/tauri-bridge-parts/bootstrap-overlay";
import "./styles/global.css";

applyHostOSToDOM();
const desktop = window.__TAURI_INTERNALS__ && !window.__HERMES_RUNTIME__;
const overlay = desktop ? showBootstrapOverlay() : undefined;

// The dashboard and WebView start independently. Keep the first paint
// independent of React, and load the renderer alongside the native bridge.
async function bootstrap() {
  const [{ renderApp }] = await Promise.all([
    import("./render-app"),
    overlay && import("./lib/tauri-bridge").then(({ installTauriBridge }) => installTauriBridge(overlay)),
  ]);
  await renderApp(overlay);
}

void bootstrap().catch((error) => {
  console.error("Hermes Desktop bootstrap failed:", error);
  const message = error instanceof Error ? error.message : String(error);
  if (window.__TAURI_INTERNALS__) {
    (overlay ?? showBootstrapOverlay()).update("error", message);
  } else {
    showBrowserBootstrapError(message);
  }
});
