// Keep the first-paint entry independent of React, the UI store and transport.
import type { StartupStatus } from "./tauri-bridge-parts/startup-progress";
import type { PerfId } from "./telemetry-perf-contract";

let boot: number | undefined;
let anchor: { status: Omit<StartupStatus, "message">; js: number; versionMs?: number } | undefined;
let verified: number | undefined;
let hydrated: number | undefined;
let importing: number | undefined;
let imported: number | undefined;
let failed = false;

export function markWebBootStart(): void {
  if (boot !== undefined) return;
  boot = performance.now();
  verified = hydrated = importing = imported = undefined;
  failed = false;
}

// Keep only numeric timings and closed enums. Never retain the native message.
export function markBridgeAnchor(status: StartupStatus | undefined, claimed: boolean): void {
  if (!claimed || !status || boot === undefined) return;
  const { phase, elapsedMs, anchorNowMs, rustEnvMs, rustInstallMs, rustCoreMs, launchKind, firstLaunchAfterUpdate } = status;
  anchor = {
    js: performance.now(),
    status: { phase, elapsedMs, anchorNowMs, rustEnvMs, rustInstallMs, rustCoreMs, launchKind, firstLaunchAfterUpdate },
  };
}

// The compatibility check bypasses transport and runs before consent is
// hydrated. Keep only this duration until the same gate as the waterfall.
export function markVersionRequest(ms: number): void {
  if (anchor && verified === undefined) anchor.versionMs = ms;
}

export function markVersionVerified(recovery: boolean): void {
  verified = performance.now();
  failed = recovery;
}
export function markUiStoreReady(): void { hydrated = performance.now(); }
export function markAppImportStart(): void { importing = performance.now(); }
export function markAppImported(): void { imported = performance.now(); }

export function finishStartup(record: (m: PerfId, s: string, value: number) => void, error = false): void {
  if (!anchor || boot === undefined) return;
  const end = performance.now();
  const { status, js, versionMs } = anchor;
  anchor = undefined;
  boot = undefined;
  const { anchorNowMs, elapsedMs, rustEnvMs, rustInstallMs, rustCoreMs, launchKind } = status;
  if (anchorNowMs == null || elapsedMs == null || !launchKind) return;
  const scope = error || failed || status.phase === "error" || status.phase === "ready-offline" ? "failed"
    : status.firstLaunchAfterUpdate && launchKind === "cold_start" ? "cold_after_update" : launchKind;
  const offset = anchorNowMs - js;
  const gateEnd = Math.max(verified ?? 0, hydrated ?? verified ?? end);
  const screenStart = importing ?? gateEnd;
  const importEnd = imported ?? end;
  if (versionMs !== undefined) record("api_latency_ms", "api_version", versionMs);
  record("startup_total_ms", scope, end + offset);
  if (rustEnvMs != null) record("startup_rust_env_ms", scope, rustEnvMs);
  if (rustInstallMs != null && rustInstallMs > 0) record("startup_rust_install_ms", scope, rustInstallMs);
  if (rustCoreMs != null) record("startup_rust_core_ms", scope, rustCoreMs);
  record("startup_bridge_gate_ms", scope, Math.max(0, gateEnd + offset - elapsedMs));
  record("startup_web_screen_ms", scope, (importEnd - screenStart) + (end - importEnd));
}
