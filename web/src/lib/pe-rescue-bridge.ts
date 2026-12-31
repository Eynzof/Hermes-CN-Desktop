import {
  PeRescueCommands,
  RuntimeRecoverySchema,
  type BuildRescuePromptInput,
  type ConfigInspectResult,
  type OfflineLogTailResult,
  type ReadOfflineLogTailInput,
  type RescuePromptResult,
  type ResetConfigResult,
  type RuntimeInfo,
  type RuntimeRecoveryInfo,
} from "@hermes/protocol";
import { runtime } from "./runtime";
import type { NetworkProxyBridge, NetworkProxyStatus } from "./tauri-bridge";
import { invokeCommand } from "./tauri-bridge-parts/ipc-helpers";

export {
  clearPeColdStartContext,
  consumeForcePeFlag,
  FORCE_PE_SESSION_KEY,
  getPeColdStartContext,
  markForcePeNextReload,
  setPeColdStartContext,
  type PeColdStartContext,
} from "./tauri-bridge-parts/pe-handoff";

export function hasPeRescueIpc(): boolean {
  return typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__);
}

export async function readOfflineLogTail(
  input: ReadOfflineLogTailInput = {},
): Promise<OfflineLogTailResult> {
  const args = PeRescueCommands.read_offline_log_tail.args.parse({ input });
  const raw = await invokeCommand<unknown>("read_offline_log_tail", args);
  return PeRescueCommands.read_offline_log_tail.result.parse(raw);
}

export async function inspectConfigYaml(): Promise<ConfigInspectResult> {
  const args = PeRescueCommands.inspect_config_yaml.args.parse({});
  const raw = await invokeCommand<unknown>("inspect_config_yaml", args);
  return PeRescueCommands.inspect_config_yaml.result.parse(raw);
}

export async function resetConfigYamlWithBackup(): Promise<ResetConfigResult> {
  const args = PeRescueCommands.reset_config_yaml_with_backup.args.parse({});
  const raw = await invokeCommand<unknown>("reset_config_yaml_with_backup", args);
  return PeRescueCommands.reset_config_yaml_with_backup.result.parse(raw);
}

export async function buildExternalAiRescuePrompt(
  input: BuildRescuePromptInput,
): Promise<RescuePromptResult> {
  const args = PeRescueCommands.build_external_ai_rescue_prompt.args.parse({ input });
  const raw = await invokeCommand<unknown>("build_external_ai_rescue_prompt", args);
  return PeRescueCommands.build_external_ai_rescue_prompt.result.parse(raw);
}

export async function clearQuarantinedRuntimeVersion(version: string): Promise<null> {
  const args = PeRescueCommands.runtime_clear_quarantined_version.args.parse({ version });
  const raw = await invokeCommand<unknown>("runtime_clear_quarantined_version", args);
  return PeRescueCommands.runtime_clear_quarantined_version.result.parse(raw ?? null);
}

export function parseRuntimeRecoveryInfo(raw: unknown): Required<
  Pick<RuntimeRecoveryInfo, "badVersions" | "supervisorPaused" | "autoRestartCount">
> &
  Pick<RuntimeRecoveryInfo, "lastGood" | "lastExitCode"> {
  const candidate = raw && typeof raw === "object" ? raw : {};
  return RuntimeRecoverySchema.parse(candidate);
}

export interface RollbackCandidate {
  version: string;
  source: "lastGood" | "previous";
}

/**
 * Resolve a valid rollback target matching Rust's offline rollback priority:
 * prefer `lastGood`, falling back to `previousRuntimeVersion`, rejecting any
 * version equal to the active runtime or currently quarantined in `badVersions`.
 */
export function resolveRollbackCandidate(info: RuntimeInfo | null): RollbackCandidate | null {
  if (!info) return null;
  const currentVersion = info.current?.runtimeVersion?.trim() || "";
  const quarantined = new Set(
    (info.badVersions ?? [])
      .map((entry) => entry.runtimeVersion.trim())
      .filter(Boolean),
  );
  const isUsable = (candidate: string | undefined): candidate is string => {
    const version = candidate?.trim();
    if (!version) return false;
    if (currentVersion && version === currentVersion) return false;
    if (quarantined.has(version)) return false;
    return true;
  };
  if (isUsable(info.lastGood?.runtimeVersion)) {
    return { version: info.lastGood!.runtimeVersion.trim(), source: "lastGood" };
  }
  if (isUsable(info.current?.previousRuntimeVersion)) {
    return { version: info.current!.previousRuntimeVersion!.trim(), source: "previous" };
  }
  return null;
}

/**
 * Pick the quarantined version to clear during auto-repair: prefer the active
 * `current.runtimeVersion` if quarantined, otherwise the most recently added
 * tail entry (`badVersions.at(-1)`), matching Rust `quarantine_runtime_version`.
 */
export function resolveQuarantinedVersionToClear(info: RuntimeInfo | null): string | null {
  const bad = info?.badVersions ?? [];
  if (bad.length === 0) return null;
  const currentVersion = info?.current?.runtimeVersion?.trim();
  if (currentVersion) {
    const matched = bad.find((entry) => entry.runtimeVersion.trim() === currentVersion);
    if (matched) return matched.runtimeVersion.trim();
  }
  const latest = bad[bad.length - 1]?.runtimeVersion?.trim();
  return latest || null;
}

export async function fetchPeRuntimeInfo(): Promise<RuntimeInfo | null> {
  let raw: RuntimeInfo | undefined;
  if (typeof window !== "undefined" && typeof window.hermesDesktop?.getRuntimeInfo === "function") {
    raw = await window.hermesDesktop.getRuntimeInfo();
  } else if (hasPeRescueIpc()) {
    raw = await invokeCommand<RuntimeInfo>("runtime_info");
  }
  if (!raw || typeof raw !== "object") return null;
  const recovery = parseRuntimeRecoveryInfo(raw);
  return { ...raw, ...recovery };
}

export async function startAndSyncManagedRuntime(): Promise<{ ok: boolean; recovered: boolean }> {
  const desktop = typeof window === "undefined" ? undefined : window.hermesDesktop;
  if (!desktop?.startManagedRuntime) return { ok: false, recovered: false };
  const result = await desktop.startManagedRuntime();
  if (!result.ok || !result.backendReady) {
    runtime.applyRuntimeControlResult(result);
    return { ok: false, recovered: false };
  }
  if (typeof desktop.refreshGatewayUrl === "function") {
    await desktop.refreshGatewayUrl();
    return { ok: true, recovered: true };
  }
  runtime.applyRuntimeControlResult(result);
  return { ok: true, recovered: true };
}

export async function rollbackAndSyncManagedRuntime(): Promise<{ ok: boolean; recovered: boolean }> {
  const desktop = typeof window === "undefined" ? undefined : window.hermesDesktop;
  if (!desktop) return { ok: false, recovered: false };

  if (typeof desktop.rollbackRuntime === "function") {
    const res = await desktop.rollbackRuntime();
    if (!res.ok) return { ok: false, recovered: false };
    // Rust runtime_rollback launches the restored runtime (`start = true`).
    // Refresh gateway config first and only start explicitly if still offline.
    if (typeof desktop.refreshGatewayUrl === "function") {
      try {
        await desktop.refreshGatewayUrl();
      } catch {
        // Fall through to check readiness and start if the runtime is still stopped.
      }
      if (runtime.isBackendReady()) {
        return { ok: true, recovered: true };
      }
    }
    const started = await startAndSyncManagedRuntime();
    return { ok: true, recovered: started.recovered };
  }

  if (typeof desktop.softwareUpdateRollback === "function") {
    const state = await desktop.softwareUpdateRollback("runtime");
    if (state.phase === "error") return { ok: false, recovered: false };
    if (typeof desktop.refreshGatewayUrl === "function") {
      try {
        await desktop.refreshGatewayUrl();
      } catch {
        // Offline software_update_rollback does not auto-start the runtime.
      }
      if (runtime.isBackendReady()) {
        return { ok: true, recovered: true };
      }
    }
    const started = await startAndSyncManagedRuntime();
    return { ok: true, recovered: started.recovered };
  }

  return { ok: false, recovered: false };
}

export async function reinstallAndSyncManagedRuntime(): Promise<{ ok: boolean; recovered: boolean }> {
  const desktop = typeof window === "undefined" ? undefined : window.hermesDesktop;
  if (!desktop?.reinstallManagedRuntime) return { ok: false, recovered: false };
  const res = await desktop.reinstallManagedRuntime();
  if (!res.ok) {
    runtime.applyRuntimeControlResult(res);
    return { ok: false, recovered: false };
  }
  if (res.backendReady) {
    if (typeof desktop.refreshGatewayUrl === "function") {
      await desktop.refreshGatewayUrl();
      if (runtime.isBackendReady()) {
        return { ok: true, recovered: true };
      }
    } else {
      runtime.applyRuntimeControlResult(res);
      return { ok: true, recovered: true };
    }
  }
  const started = await startAndSyncManagedRuntime();
  return { ok: true, recovered: started.recovered };
}

function getProxyBridge(): Partial<NetworkProxyBridge> | null {
  if (typeof window === "undefined") return null;
  const desktop = window.hermesDesktop as Partial<NetworkProxyBridge> | undefined;
  return desktop ?? null;
}

export async function readOfflineProxyStatus(): Promise<NetworkProxyStatus | null> {
  const bridge = getProxyBridge();
  if (typeof bridge?.proxyGetStatus === "function") {
    return bridge.proxyGetStatus();
  }
  if (hasPeRescueIpc()) {
    return invokeCommand<NetworkProxyStatus>("proxy_get_status");
  }
  return null;
}

export async function probeManualProxyReachable(status: NetworkProxyStatus): Promise<boolean> {
  if (status.config.mode !== "manual") return true;
  const bridge = getProxyBridge();
  const tester =
    typeof bridge?.proxyTestDraft === "function"
      ? bridge.proxyTestDraft
      : hasPeRescueIpc()
        ? (input: { config: NetworkProxyStatus["config"]; target: "duckduckgo" | "xai" }) =>
            invokeCommand<{ status: string }>("proxy_test_draft", input)
        : null;
  if (!tester) return true;
  try {
    const result = await tester({ config: status.config, target: "duckduckgo" });
    return !["proxy_unreachable", "timeout", "protocol_mismatch"].includes(result.status);
  } catch {
    return false;
  }
}

export async function switchProxyToDirectOffline(
  current?: NetworkProxyStatus | null,
): Promise<NetworkProxyStatus | null> {
  const config: NetworkProxyStatus["config"] = {
    schemaVersion: 1,
    mode: "direct",
    manual: current?.config.manual ?? {
      scheme: "http",
      host: "127.0.0.1",
      port: 7890,
      credentialRef: null,
    },
    bypass: current?.config.bypass ?? [],
  };
  const bridge = getProxyBridge();
  if (typeof bridge?.proxySaveConfig === "function") {
    return bridge.proxySaveConfig({ config, restartGateway: false });
  }
  if (hasPeRescueIpc()) {
    return invokeCommand<NetworkProxyStatus>("proxy_save_config", {
      config,
      restartGateway: false,
    });
  }
  return null;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (hasPeRescueIpc() || runtime.platform === "tauri") {
    try {
      const mod = await import("@tauri-apps/plugin-clipboard-manager");
      if (typeof mod.writeText === "function") {
        await mod.writeText(text);
        return true;
      }
    } catch {
      // Fall through to Web Clipboard API / execCommand fallback below.
    }
  }
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback below.
    }
  }
  if (typeof document === "undefined" || !document.body) return false;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";
  document.body.appendChild(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  } finally {
    textarea.remove();
  }
  return ok;
}
