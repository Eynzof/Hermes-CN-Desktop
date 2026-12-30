import { isDemoMode } from "@/demo/flag";
import { detectHostOS, runtime } from "@/lib/runtime";
import { invokeCommand } from "@/lib/tauri-bridge-parts/ipc-helpers";

export type ExternalAccessPlatform = "macos" | "windows" | "linux";
export type ShimState = "installed" | "not_installed" | "conflict" | "broken";
export type ShimCommandName = "hermes" | "hermes-desktop";

export interface ExternalAccessShimStatus {
  state: ShimState;
  commandName: string | null;
  shimPath: string;
  installDir: string;
  inPath: boolean;
  conflictPath: string | null;
  suggestedCommandName: string;
}

export interface ExternalAccessMcpStatus {
  commandPath: string;
  usingFallbackBinary: boolean;
  defaultReadOnly: boolean;
}

export interface ExternalAccessAcpStatus {
  commandPath: string;
  zedConfigPath: string;
  zedInstalled: boolean;
  zedConfigured: boolean;
}

export interface ExternalAccessLocalApiStatus {
  enabled: boolean;
  host: string;
  port: number;
  baseUrl: string;
  hasKey: boolean;
  keyMasked: string | null;
  reachable: boolean;
}

export interface ExternalAccessStatus {
  platform: ExternalAccessPlatform;
  profile: string;
  availableProfiles: string[];
  hermesHome: string;
  runtimeReady: boolean;
  runtimeVersion: string | null;
  runtimeBinPath: string | null;
  shim: ExternalAccessShimStatus;
  mcp: ExternalAccessMcpStatus;
  acp: ExternalAccessAcpStatus;
  localApi: ExternalAccessLocalApiStatus;
}

export interface ExternalAccessShimMutationResult {
  ok: boolean;
  commandName: string | null;
  shimPath: string;
  inPath: boolean;
  pathUpdated: boolean;
  shellProfilePath: string | null;
  verifyOutput: string | null;
  error: string | null;
}

export interface ExternalAccessMcpTestResult {
  ok: boolean;
  latencyMs?: number;
  mode?: string;
  tools?: string[];
  detail?: string | null;
  error?: string | null;
}

export interface ExternalAccessAcpTestResult {
  ok: boolean;
  latencyMs?: number;
  detail?: string | null;
  error?: string | null;
}

export interface ExternalAccessWriteZedResult {
  ok: boolean;
  configPath: string;
  backupPath?: string | null;
  detail?: string | null;
  error?: string | null;
}

export interface ExternalAccessApiKeyResult {
  hasKey: boolean;
  apiKey: string | null;
}

export interface SaveExternalAccessLocalApiInput {
  profile?: string;
  enabled: boolean;
  port: number;
  regenerateKey?: boolean;
}

export interface ExternalAccessSaveLocalApiResult {
  ok: boolean;
  enabled: boolean;
  host: string;
  port: number;
  baseUrl: string;
  hasKey: boolean;
  keyMasked: string | null;
  needsGatewayRestart: boolean;
  error?: string | null;
}

export interface ExternalAccessProbeLocalApiResult {
  ok: boolean;
  statusCode?: number | null;
  latencyMs?: number;
  detail?: string | null;
  error?: string | null;
}

const NON_DESKTOP_ERROR = "仅在桌面端本机模式下可执行此操作";

export function hasNativeExternalAccessIpc(): boolean {
  if (typeof window === "undefined") return false;
  if (
    isDemoMode() ||
    runtime.isGatewayWebapp() ||
    Boolean(window.__HERMES_RUNTIME__?.browserCompanion)
  ) {
    return false;
  }
  const internals = window.__TAURI_INTERNALS__ as { invoke?: unknown } | undefined;
  return typeof internals?.invoke === "function";
}

function normalizePlatform(): ExternalAccessPlatform {
  const os = detectHostOS();
  if (os === "windows" || os === "linux" || os === "macos") return os;
  return "macos";
}

export function buildFallbackExternalAccessStatus(profile?: string): ExternalAccessStatus {
  const platform = normalizePlatform();
  const normalizedProfile = profile?.trim() || runtime.getCurrentProfile()?.trim() || "default";
  const availableProfiles =
    normalizedProfile === "default" ? ["default"] : ["default", normalizedProfile];

  if (platform === "windows") {
    const installDir = "C:\\Users\\user\\AppData\\Local\\HermesCN\\bin";
    const shimPath = `${installDir}\\hermes.cmd`;
    const baseHome = "C:\\Users\\user\\.hermes";
    const hermesHome =
      normalizedProfile === "default"
        ? baseHome
        : `${baseHome}\\profiles\\${normalizedProfile}`;
    return {
      platform,
      profile: normalizedProfile,
      availableProfiles,
      hermesHome,
      runtimeReady: false,
      runtimeVersion: null,
      runtimeBinPath: null,
      shim: {
        state: "not_installed",
        commandName: null,
        shimPath,
        installDir,
        inPath: false,
        conflictPath: null,
        suggestedCommandName: "hermes",
      },
      mcp: {
        commandPath: shimPath,
        usingFallbackBinary: false,
        defaultReadOnly: true,
      },
      acp: {
        commandPath: shimPath,
        zedConfigPath: "C:\\Users\\user\\AppData\\Roaming\\Zed\\settings.json",
        zedInstalled: false,
        zedConfigured: false,
      },
      localApi: {
        enabled: false,
        host: "127.0.0.1",
        port: 8642,
        baseUrl: "http://127.0.0.1:8642/v1",
        hasKey: false,
        keyMasked: null,
        reachable: false,
      },
    };
  }

  const homeDir = platform === "linux" ? "/home/user" : "/Users/user";
  const installDir = `${homeDir}/.local/bin`;
  const shimPath = `${installDir}/hermes`;
  const baseHome = `${homeDir}/.hermes`;
  const hermesHome =
    normalizedProfile === "default" ? baseHome : `${baseHome}/profiles/${normalizedProfile}`;
  return {
    platform,
    profile: normalizedProfile,
    availableProfiles,
    hermesHome,
    runtimeReady: false,
    runtimeVersion: null,
    runtimeBinPath: null,
    shim: {
      state: "not_installed",
      commandName: null,
      shimPath,
      installDir,
      inPath: false,
      conflictPath: null,
      suggestedCommandName: "hermes",
    },
    mcp: {
      commandPath: shimPath,
      usingFallbackBinary: false,
      defaultReadOnly: true,
    },
    acp: {
      commandPath: shimPath,
      zedConfigPath: `${homeDir}/.config/zed/settings.json`,
      zedInstalled: false,
      zedConfigured: false,
    },
    localApi: {
      enabled: false,
      host: "127.0.0.1",
      port: 8642,
      baseUrl: "http://127.0.0.1:8642/v1",
      hasKey: false,
      keyMasked: null,
      reachable: false,
    },
  };
}

function assertNativeIpc(): void {
  if (!hasNativeExternalAccessIpc()) {
    throw new Error(NON_DESKTOP_ERROR);
  }
}

export function getExternalAccessErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  if (typeof error === "string" && error.trim()) {
    return error.trim();
  }
  return fallback;
}

export async function fetchExternalAccessStatus(
  profile?: string,
): Promise<{ status: ExternalAccessStatus; nativeAvailable: boolean }> {
  if (!hasNativeExternalAccessIpc()) {
    return {
      status: buildFallbackExternalAccessStatus(profile),
      nativeAvailable: false,
    };
  }
  const args = profile ? { profile } : {};
  const status = await invokeCommand<ExternalAccessStatus>("external_access_status", args);
  return { status, nativeAvailable: true };
}

export async function installExternalAccessShim(options: {
  commandName?: ShimCommandName;
  addToPath?: boolean;
} = {}): Promise<ExternalAccessShimMutationResult> {
  assertNativeIpc();
  const args: Record<string, unknown> = {};
  if (options.commandName !== undefined) args.commandName = options.commandName;
  if (options.addToPath !== undefined) args.addToPath = options.addToPath;
  return invokeCommand<ExternalAccessShimMutationResult>("external_access_install_shim", args);
}

export async function uninstallExternalAccessShim(options: {
  commandName?: ShimCommandName;
} = {}): Promise<ExternalAccessShimMutationResult> {
  assertNativeIpc();
  const args: Record<string, unknown> = {};
  if (options.commandName !== undefined) args.commandName = options.commandName;
  return invokeCommand<ExternalAccessShimMutationResult>("external_access_uninstall_shim", args);
}

export async function testExternalAccessMcp(options: {
  profile?: string;
  allowAsk: boolean;
}): Promise<ExternalAccessMcpTestResult> {
  assertNativeIpc();
  const args: Record<string, unknown> = { allowAsk: options.allowAsk };
  if (options.profile) args.profile = options.profile;
  return invokeCommand<ExternalAccessMcpTestResult>("external_access_test_mcp", args);
}

export async function testExternalAccessAcp(
  profile?: string,
): Promise<ExternalAccessAcpTestResult> {
  assertNativeIpc();
  const args = profile ? { profile } : {};
  return invokeCommand<ExternalAccessAcpTestResult>("external_access_test_acp", args);
}

export async function writeExternalAccessZedConfig(
  profile?: string,
): Promise<ExternalAccessWriteZedResult> {
  assertNativeIpc();
  const args = profile ? { profile } : {};
  return invokeCommand<ExternalAccessWriteZedResult>("external_access_write_zed_config", args);
}

export async function getExternalAccessApiKey(
  profile?: string,
): Promise<ExternalAccessApiKeyResult> {
  assertNativeIpc();
  const args = profile ? { profile } : {};
  return invokeCommand<ExternalAccessApiKeyResult>("external_access_get_api_key", args);
}

export async function saveExternalAccessLocalApi(
  input: SaveExternalAccessLocalApiInput,
): Promise<ExternalAccessSaveLocalApiResult> {
  assertNativeIpc();
  return invokeCommand<ExternalAccessSaveLocalApiResult>("external_access_save_local_api", {
    input,
  });
}

export async function probeExternalAccessLocalApi(
  profile?: string,
): Promise<ExternalAccessProbeLocalApiResult> {
  assertNativeIpc();
  const args = profile ? { profile } : {};
  return invokeCommand<ExternalAccessProbeLocalApiResult>("external_access_probe_local_api", args);
}
