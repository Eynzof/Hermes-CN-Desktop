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
import type { NetworkProxyBridge, NetworkProxyStatus } from "./tauri-bridge";
import { invokeCommand } from "./tauri-bridge-parts/ipc-helpers";

export const FORCE_PE_SESSION_KEY = "hermes-force-pe";

export interface PeColdStartContext {
  summary: string;
  frontendError?: string;
  stage?: string;
  exitCode?: number;
  forced?: boolean;
}

let coldStartContext: PeColdStartContext | null = null;

export function setPeColdStartContext(context: PeColdStartContext | null): void {
  coldStartContext = context;
}

export function getPeColdStartContext(): PeColdStartContext | null {
  return coldStartContext;
}

export function clearPeColdStartContext(): void {
  coldStartContext = null;
}

export function markForcePeNextReload(): void {
  try {
    window.sessionStorage?.setItem(FORCE_PE_SESSION_KEY, "1");
  } catch {
    // Storage may be blocked in restricted webviews; reload still proceeds.
  }
}

export function consumeForcePeFlag(): boolean {
  try {
    const flag = window.sessionStorage?.getItem(FORCE_PE_SESSION_KEY);
    if (flag === "1") {
      window.sessionStorage.removeItem(FORCE_PE_SESSION_KEY);
      return true;
    }
  } catch {
    // Ignore storage access failures during bootstrap.
  }
  return false;
}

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
