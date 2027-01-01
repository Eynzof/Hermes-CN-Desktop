import { markWebBootStart, finishStartup } from "./lib/startup-perf";
import { applyHostOSToDOM } from "./lib/host-os";
import { showBootstrapOverlay, showBrowserBootstrapError } from "./lib/tauri-bridge-parts/bootstrap-overlay";
import "./styles/global.css";

markWebBootStart();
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

function formatBootstrapFailure(error: unknown): string {
  if (error instanceof Error) {
    const headline = error.name ? `${error.name}: ${error.message}` : error.message;
    const stackLines = error.stack
      ? error.stack.split("\n").slice(0, 6).join("\n")
      : "";
    return (stackLines || headline || "主界面启动异常").slice(0, 1200);
  }
  return String(error || "主界面启动异常").slice(0, 1200);
}

void bootstrap().catch((error) => {
  console.error("Hermes Desktop bootstrap failed:", error);
  const message = formatBootstrapFailure(error);
  if (window.__TAURI_INTERNALS__) {
    (overlay ?? showBootstrapOverlay()).update("error", message);
    void import("./lib/telemetry-perf").then(({ recordPerf }) => finishStartup(recordPerf, true)).catch(() => {});
  } else {
    showBrowserBootstrapError(message);
  }
});
