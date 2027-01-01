import { isAppVisible, subscribeAppVisibility } from "./app-visibility";
import { getTelemetryToggleEpoch, subscribeTelemetryGateChange } from "./telemetry-gate";
import { canRecordPerf, recordPerf, startPerfTimer } from "./telemetry-perf";

let frame: number | undefined;
let lastFrame: number | undefined;
let lastActivity = 0;
let deadline = 0;

function stopFrames(): void {
  if (frame !== undefined) cancelAnimationFrame(frame);
  frame = lastFrame = undefined;
}

function tick(now: number): void {
  frame = undefined;
  if (!isAppVisible() || !canRecordPerf() || now >= deadline || now - lastActivity >= 2000) {
    stopFrames();
    return;
  }
  const delta = lastFrame === undefined ? 0 : now - lastFrame;
  if (delta > 0 && delta <= 5000) recordPerf("frame_jank_ms", "active", delta);
  lastFrame = now;
  frame = requestAnimationFrame(tick);
}

// Sliding three-second activity window with a shorter two-second idle cutoff.
// No timers or animation callbacks are armed by merely loading the page.
export function notePerfActivity(): void {
  if (typeof requestAnimationFrame !== "function" || !isAppVisible() || !canRecordPerf()) return;
  const now = performance.now();
  if (now - lastActivity >= 2000) lastFrame = undefined;
  lastActivity = now;
  deadline = now + 3000;
  frame ??= requestAnimationFrame(tick);
}

export function gatewayConnectTimer(): (state: string) => void {
  let finish: (() => void) | undefined;
  return state => {
    if (state === "connecting") finish ??= startPerfTimer("api_latency_ms", "api_ws_connect");
    else {
      if (state === "open") finish?.();
      finish = undefined;
    }
  };
}

let vitalsStarted = false;
async function installVitals(): Promise<void> {
  if (vitalsStarted || typeof PerformanceObserver === "undefined" || !canRecordPerf()) return;
  vitalsStarted = true;
  const epoch = getTelemetryToggleEpoch();
  try {
    const { onFCP, onLCP, onINP } = await import("web-vitals");
    if (epoch !== getTelemetryToggleEpoch() || !canRecordPerf()) return;
    for (const [subscribe, m] of [
      [onFCP, "web_vital_fcp_ms"], [onLCP, "web_vital_lcp_ms"], [onINP, "web_vital_inp_ms"],
    ] as const) {
      try {
        subscribe(({ value }: { value: number }) => {
          if (epoch === getTelemetryToggleEpoch()) recordPerf(m, "main", value);
        });
      } catch { /* Individual observers are optional on WebKit. */ }
    }
  } catch { /* A missing optional chunk must not fail bootstrap. */ }
}

export function installPerfProbes(): () => void {
  let disposed = false;
  let sampling = false;
  const sample = async () => {
    if (sampling || !isAppVisible() || !canRecordPerf()) return;
    const epoch = getTelemetryToggleEpoch();
    sampling = true;
    try {
      const memory = await window.hermesDesktop?.webMemoryStatus?.();
      if (!disposed && epoch === getTelemetryToggleEpoch() && isAppVisible() && memory && memory.footprint > 0) {
        recordPerf("webview_mem_mb", "main", Math.round(memory.footprint / 1048576));
      }
    } catch { /* Unsupported or restarting renderer. */ }
    finally { sampling = false; }
  };
  const events = ["pointerdown", "wheel", "keydown"] as const;
  for (const event of events) window.addEventListener(event, notePerfActivity, { capture: true, passive: true });
  const unsubscribe = subscribeAppVisibility(visible => { if (!visible) stopFrames(); });
  const unsubscribeGate = subscribeTelemetryGateChange(stopFrames);
  const interval = window.setInterval(sample, 5 * 60_000);
  void installVitals();
  return () => {
    disposed = true;
    stopFrames();
    window.clearInterval(interval);
    unsubscribe();
    unsubscribeGate();
    for (const event of events) window.removeEventListener(event, notePerfActivity, true);
  };
}

export function schedulePerfCheck(check: () => void, jitterMs = Math.floor(Math.random() * 30_001)) {
  const timer = window.setTimeout(check, jitterMs);
  return () => window.clearTimeout(timer);
}
