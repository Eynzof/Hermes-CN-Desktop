// Update download source configuration (`update-config.json`).
//
// Mirrors `src/update_config.rs`. One JSON file in the desktop data directory
// controls where the unified self-update flow downloads from. The cascade is
// file > `HERMES_UPDATE_*` env > baked defaults > hardcoded fallback.

import type {
  ImportUpdateInvitationInput,
  UpdateConfig,
  UpdateConfigSnapshot,
  UpdateCredentialStatus,
} from "@hermes/protocol";

export const DEFAULT_RELEASE_MANIFEST_URL = __DESKTOP_IDENTITY__.releaseManifestUrl;
export const DEFAULT_RUNTIME_BASE_URL = __DESKTOP_IDENTITY__.runtimeBaseUrl;
export const DEFAULT_OFFICIAL_SHELL_UPDATER_ENDPOINT =
  "https://hot-update.hermesagent.org.cn/v1/check/{{channel}}/{{target}}/{{arch}}/{{current_version}}";
export const DEFAULT_UPDATE_CHANNEL = "stable";
export const DEFAULT_UPDATE_TIMEOUT_SECONDS = 10;
export const UPDATE_CHANNELS = ["stable", "beta", "canary", "prototype"] as const;

export function isDefaultShellUpdaterEndpoint(
  endpoint: string,
  stateCustomSource?: boolean,
): boolean {
  const trimmed = endpoint.trim();
  if (!trimmed) return true;
  if (trimmed === DEFAULT_OFFICIAL_SHELL_UPDATER_ENDPOINT) return true;
  return stateCustomSource === false;
}

export function defaultUpdateConfig(): UpdateConfig {
  return {
    schemaVersion: 2,
    channel: DEFAULT_UPDATE_CHANNEL,
    deviceId: "",
    shellUpdaterEndpoint: "",
    releaseManifestUrl: DEFAULT_RELEASE_MANIFEST_URL,
    runtimeBaseUrl: DEFAULT_RUNTIME_BASE_URL,
    runtimeManifestUrl: "",
    runtimePublicKeyPem: "",
    timeoutSeconds: DEFAULT_UPDATE_TIMEOUT_SECONDS,
    verifySha256: true,
    verifySignature: true,
    mirrors: [],
  };
}

export function normalizeUpdateConfig(input: unknown): UpdateConfig {
  const fallback = defaultUpdateConfig();
  if (!input || typeof input !== "object") return fallback;
  const raw = input as Record<string, unknown>;
  return {
    schemaVersion: typeof raw.schemaVersion === "number" ? raw.schemaVersion : fallback.schemaVersion,
    channel: typeof raw.channel === "string" && raw.channel.trim() ? raw.channel : fallback.channel,
    deviceId: typeof raw.deviceId === "string" ? raw.deviceId : "",
    shellUpdaterEndpoint:
      typeof raw.shellUpdaterEndpoint === "string" ? raw.shellUpdaterEndpoint : "",
    releaseManifestUrl:
      typeof raw.releaseManifestUrl === "string" && raw.releaseManifestUrl.trim()
        ? raw.releaseManifestUrl
        : fallback.releaseManifestUrl,
    runtimeBaseUrl:
      typeof raw.runtimeBaseUrl === "string" && raw.runtimeBaseUrl.trim()
        ? raw.runtimeBaseUrl
        : fallback.runtimeBaseUrl,
    runtimeManifestUrl:
      typeof raw.runtimeManifestUrl === "string" ? raw.runtimeManifestUrl : "",
    runtimePublicKeyPem:
      typeof raw.runtimePublicKeyPem === "string" ? raw.runtimePublicKeyPem : "",
    timeoutSeconds:
      typeof raw.timeoutSeconds === "number" && raw.timeoutSeconds > 0
        ? raw.timeoutSeconds
        : fallback.timeoutSeconds,
    verifySha256:
      typeof raw.verifySha256 === "boolean" ? raw.verifySha256 : fallback.verifySha256,
    verifySignature:
      typeof raw.verifySignature === "boolean" ? raw.verifySignature : fallback.verifySignature,
    mirrors: Array.isArray(raw.mirrors)
      ? raw.mirrors.filter((m): m is { label: string; releaseManifestUrl: string; runtimeBaseUrl: string } =>
          Boolean(m && typeof m === "object"),
        )
      : [],
  };
}

/** Validate before persisting — mirrors the Rust-side localized validation rules. */
export function validateUpdateConfig(config: UpdateConfig): string | null {
  if (!UPDATE_CHANNELS.includes(config.channel as (typeof UPDATE_CHANNELS)[number])) {
    return "不支持的更新渠道，请选择稳定版、测试版或内测版";
  }
  if (config.deviceId.length > 128) {
    return "设备标识不能超过 128 个字符";
  }
  if (!/^[0-9A-Za-z._-]*$/.test(config.deviceId)) {
    return "设备标识只能包含字母、数字、点、下划线和连字符";
  }
  if (config.shellUpdaterEndpoint.trim()) {
    try {
      const endpoint = new URL(config.shellUpdaterEndpoint.trim());
      const controlHosts = new Set(__DESKTOP_IDENTITY__.controlHosts);
      const segments = endpoint.pathname.split("/").filter(Boolean);
      if (
        endpoint.protocol !== "https:" ||
        !controlHosts.has(endpoint.hostname) ||
        endpoint.username ||
        endpoint.password ||
        endpoint.search ||
        endpoint.hash ||
        segments.length !== 6 ||
        segments[0] !== "v1" ||
        segments[1] !== "check"
      ) {
        return "桌面更新检查地址必须是受信任的 HTTPS 更新服务地址";
      }
    } catch {
      return "桌面更新检查地址格式无效，请填写完整的 HTTPS 地址";
    }
  }
  const manifestTrimmed = config.releaseManifestUrl.trim();
  if (manifestTrimmed) {
    try {
      const parsed = new URL(manifestTrimmed);
      if (parsed.protocol !== "https:") {
        return "备用发布清单地址必须使用 HTTPS 地址";
      }
    } catch {
      return "备用发布清单地址格式无效，请填写完整的 HTTPS 地址";
    }
  }
  if (!Number.isInteger(config.timeoutSeconds)) {
    return "超时时间必须是 1 到 300 秒之间的整数";
  }
  if (config.timeoutSeconds < 1 || config.timeoutSeconds > 300) {
    return "超时时间必须在 1 到 300 秒之间";
  }
  return null;
}

export function hasUpdateConfigBridge(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean(window.hermesDesktop?.getUpdateConfig && window.hermesDesktop?.setUpdateConfig)
  );
}

export async function getUpdateConfig(): Promise<UpdateConfigSnapshot> {
  if (!window.hermesDesktop?.getUpdateConfig) {
    throw new Error("当前环境不支持配置更新源");
  }
  return window.hermesDesktop.getUpdateConfig();
}

export async function setUpdateConfig(config: UpdateConfig): Promise<UpdateConfigSnapshot> {
  const error = validateUpdateConfig(config);
  if (error) throw new Error(error);
  if (!window.hermesDesktop?.setUpdateConfig) {
    throw new Error("当前环境不支持配置更新源");
  }
  return window.hermesDesktop.setUpdateConfig(config);
}

export function parseUpdateInvitation(text: string): ImportUpdateInvitationInput {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("邀请配置格式无效，请确认粘贴了完整的邀请配置");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("邀请配置格式无效，请确认粘贴了完整的邀请配置");
  }
  const raw = value as Record<string, unknown>;
  if (raw.schemaVersion !== 1) {
    throw new Error("邀请配置格式版本不受支持，请获取最新的内测邀请配置");
  }
  if (!(["prototype", "canary", "beta"] as readonly unknown[]).includes(raw.channel)) {
    throw new Error("内测邀请配置仅适用于测试版或内测版通道");
  }
  if (typeof raw.endpoint !== "string" || !raw.endpoint.trim()) {
    throw new Error("邀请配置缺少更新服务地址，请核对后重新粘贴");
  }
  if (
    typeof raw.deviceId !== "string" || !raw.deviceId.trim() ||
    typeof raw.token !== "string" || !raw.token.trim()
  ) {
    throw new Error("邀请配置缺少设备标识或访问令牌，请核对后重新粘贴");
  }
  return {
    schemaVersion: 1,
    endpoint: raw.endpoint.trim(),
    channel: raw.channel as ImportUpdateInvitationInput["channel"],
    deviceId: raw.deviceId.trim(),
    token: raw.token.trim(),
  };
}

export async function importUpdateInvitation(text: string): Promise<UpdateConfigSnapshot> {
  if (!window.hermesDesktop?.importUpdateInvitation) {
    throw new Error("当前环境不支持导入系统凭据");
  }
  return window.hermesDesktop.importUpdateInvitation(parseUpdateInvitation(text));
}

export async function getUpdateCredentialStatus(): Promise<UpdateCredentialStatus> {
  if (!window.hermesDesktop?.getUpdateCredentialStatus) {
    throw new Error("当前环境无法读取系统凭据状态");
  }
  return window.hermesDesktop.getUpdateCredentialStatus();
}
