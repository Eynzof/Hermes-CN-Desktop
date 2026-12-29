import { fetchJSON } from "@/lib/transport";
import {
  fetchWebappAccessStatus,
  verifyWebappServing,
  type WebappAccessStatus,
} from "@/lib/webapp-access-api";

export const MIN_MOBILE_CORE_VERSION = "1.0.3";
export const MOBILE_PUSH_PLUGIN_NAME = "hermes-mobile-app-connector";

export type DiagnosticLevel = "pass" | "warn" | "fail" | "info";
export type PluginsHubReadState = "ok" | "not_found" | "error";
export type MobileAddressIssue =
  | "none"
  | "lan-missing"
  | "public-non-https"
  | "restart-required"
  | "malformed"
  | "unverified"
  | "disabled";

export interface MobileDiagnosticItem {
  id: "core-version" | "auth-provider" | "address-tls" | "profiles" | "push-plugin";
  title: string;
  level: DiagnosticLevel;
  badge: string;
  summary: string;
  detail: string;
}

export interface MobileAuthProvider {
  name: string;
  display_name?: string;
  supports_password?: boolean;
}

export interface MobileAccessRawSnapshot {
  webappAccess: WebappAccessStatus | null;
  webappAccessError: string | null;
  health: { ok?: boolean; version?: string; displayVersion?: string; auth_required?: boolean } | null;
  status: {
    version?: string;
    gateway_running?: boolean;
    gateway_state?: string;
    auth_required?: boolean;
    auth_providers?: string[];
    auth_flows?: string[];
    profiles?: string[];
  } | null;
  authProviders: MobileAuthProvider[] | null;
  authProvidersStatus: "ok" | "unconfigured" | "error";
  profiles: string[] | null;
  pluginsHub: {
    plugins?: Array<{ name?: string; version?: string; runtime_status?: string }>;
    orphan_dashboard_plugins?: Array<{ name?: string }>;
  } | null;
  pluginsHubState: PluginsHubReadState;
}

export interface MobileAccessDiagnosticsReport {
  checkedAt: number;
  webappStatus: WebappAccessStatus | null;
  liveUrl: string | null;
  addressIssue: MobileAddressIssue;
  isLiveServing: boolean;
  isHttpsUrl: boolean;
  isLanHttpUrl: boolean;
  username: string | null;
  coreVersion: string | null;
  profiles: string[];
  pushPluginInstalled: boolean;
  pushPluginEnabled: boolean;
  items: MobileDiagnosticItem[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function parseSemverTriplet(raw: string | null | undefined): [number, number, number] | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/^v/i, "");
  if (!trimmed || trimmed.toLowerCase() === "unknown") return null;
  const match = trimmed.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function compareSemverTriplet(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): number {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function isHttpStatusError(error: unknown, code: number): boolean {
  return error instanceof Error && new RegExp(`\\bHTTP\\s+${code}\\b`).test(error.message);
}

function isLoopbackOrUnspecifiedHost(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return true;
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "127.0.0.1" ||
    host.startsWith("127.") ||
    host === "::1" ||
    host === "0:0:0:0:0:0:0:1" ||
    host === "0.0.0.0" ||
    host === "::"
  );
}

function normalizeShareableSubpath(parsed: URL): string {
  if (parsed.pathname && parsed.pathname !== "/" && !parsed.pathname.endsWith("/")) {
    parsed.pathname = `${parsed.pathname}/`;
    return parsed.toString();
  }
  return parsed.toString().replace(/\/$/, (slash) => (parsed.pathname === "/" ? "" : slash));
}

function formatHostForUrl(rawHost: string): string {
  const trimmed = rawHost.trim().replace(/^\[|\]$/g, "");
  return trimmed.includes(":") ? `[${trimmed}]` : trimmed;
}

function sanitizeWebappAccessStatus(raw: unknown): {
  status: WebappAccessStatus | null;
  error: string | null;
} {
  if (raw === null || raw === undefined) return { status: null, error: null };
  if (!isRecord(raw) || typeof raw.enabled !== "boolean" || !isRecord(raw.gateway)) {
    return { status: null, error: "malformed_response" };
  }
  return { status: raw as unknown as WebappAccessStatus, error: null };
}

function sanitizeHealth(raw: unknown): MobileAccessRawSnapshot["health"] {
  if (!isRecord(raw)) return null;
  return {
    ok: typeof raw.ok === "boolean" ? raw.ok : undefined,
    version: typeof raw.version === "string" ? raw.version : undefined,
    displayVersion: typeof raw.displayVersion === "string" ? raw.displayVersion : undefined,
    auth_required: typeof raw.auth_required === "boolean" ? raw.auth_required : undefined,
  };
}

function sanitizeStatus(raw: unknown): MobileAccessRawSnapshot["status"] {
  if (!isRecord(raw)) return null;
  return {
    version: typeof raw.version === "string" ? raw.version : undefined,
    gateway_running: typeof raw.gateway_running === "boolean" ? raw.gateway_running : undefined,
    gateway_state: typeof raw.gateway_state === "string" ? raw.gateway_state : undefined,
    auth_required: typeof raw.auth_required === "boolean" ? raw.auth_required : undefined,
    auth_providers: Array.isArray(raw.auth_providers)
      ? raw.auth_providers.filter((item): item is string => typeof item === "string")
      : undefined,
    auth_flows: Array.isArray(raw.auth_flows)
      ? raw.auth_flows.filter((item): item is string => typeof item === "string")
      : undefined,
    profiles: Array.isArray(raw.profiles) ? extractNames(raw.profiles) : undefined,
  };
}

function sanitizeAuthProviders(raw: unknown): {
  providers: MobileAuthProvider[] | null;
  status: MobileAccessRawSnapshot["authProvidersStatus"];
} {
  if (!isRecord(raw) || !Array.isArray(raw.providers)) {
    return { providers: null, status: "error" };
  }
  const providers: MobileAuthProvider[] = [];
  for (const item of raw.providers) {
    if (!isRecord(item) || typeof item.name !== "string" || !item.name.trim()) {
      return { providers: null, status: "error" };
    }
    providers.push({
      name: item.name.trim(),
      display_name: typeof item.display_name === "string" ? item.display_name : undefined,
      supports_password:
        typeof item.supports_password === "boolean" ? item.supports_password : undefined,
    });
  }
  return {
    providers,
    status: providers.length > 0 ? "ok" : "unconfigured",
  };
}

function sanitizePluginsHub(raw: unknown): {
  hub: MobileAccessRawSnapshot["pluginsHub"];
  state: PluginsHubReadState;
} {
  if (!isRecord(raw) || !Array.isArray(raw.plugins)) {
    return { hub: null, state: "error" };
  }
  const plugins = raw.plugins
    .filter((entry): entry is Record<string, unknown> => isRecord(entry))
    .map((entry) => ({
      name: typeof entry.name === "string" ? entry.name : undefined,
      version: typeof entry.version === "string" ? entry.version : undefined,
      runtime_status: typeof entry.runtime_status === "string" ? entry.runtime_status : undefined,
    }));
  return { hub: { plugins }, state: "ok" };
}

function extractNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const names: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item.trim()) {
      names.push(item.trim());
    } else if (isRecord(item) && typeof item.name === "string" && item.name.trim()) {
      names.push(item.name.trim());
    }
  }
  return Array.from(new Set(names));
}

function findRuntimePushPlugin(
  hub: MobileAccessRawSnapshot["pluginsHub"],
): { installed: boolean; enabled: boolean } {
  if (!hub || !Array.isArray(hub.plugins)) return { installed: false, enabled: false };
  // Only count active/installed agent plugins reported in `hub.plugins`.
  // Orphan dashboard manifests (`orphan_dashboard_plugins`) lack an agent runtime plugin
  // and must never be treated as an enabled mobile push connector.
  const match = hub.plugins.find((entry) => isRecord(entry) && entry.name === MOBILE_PUSH_PLUGIN_NAME);
  if (!match) return { installed: false, enabled: false };
  const status = String(match.runtime_status ?? "").toLowerCase();
  const enabled = status === "enabled" || status === "active" || status === "running";
  return { installed: true, enabled };
}

export function resolveShareableMobileAddress(
  status: WebappAccessStatus | null | undefined,
  webappAccessError: string | null,
): {
  liveUrl: string | null;
  isLiveServing: boolean;
  isHttpsUrl: boolean;
  isLanHttpUrl: boolean;
  issue: MobileAddressIssue;
} {
  if (webappAccessError === "malformed_response") {
    return { liveUrl: null, isLiveServing: false, isHttpsUrl: false, isLanHttpUrl: false, issue: "malformed" };
  }
  if (!status || !isRecord(status) || !isRecord(status.gateway)) {
    return {
      liveUrl: null,
      isLiveServing: false,
      isHttpsUrl: false,
      isLanHttpUrl: false,
      issue: webappAccessError ? "unverified" : "disabled",
    };
  }
  if (status.restart_required === true) {
    return { liveUrl: null, isLiveServing: false, isHttpsUrl: false, isLanHttpUrl: false, issue: "restart-required" };
  }
  if (!verifyWebappServing(status, "basic")) {
    return {
      liveUrl: null,
      isLiveServing: false,
      isHttpsUrl: false,
      isLanHttpUrl: false,
      issue: status.enabled ? "unverified" : "disabled",
    };
  }

  if (status.mode === "public") {
    const rawPublic = typeof status.public_url === "string" ? status.public_url.trim() : "";
    try {
      const parsed = new URL(rawPublic);
      if (parsed.protocol !== "https:" || isLoopbackOrUnspecifiedHost(parsed.hostname)) {
        return {
          liveUrl: null,
          isLiveServing: true,
          isHttpsUrl: false,
          isLanHttpUrl: false,
          issue: "public-non-https",
        };
      }
      return {
        liveUrl: normalizeShareableSubpath(parsed),
        isLiveServing: true,
        isHttpsUrl: true,
        isLanHttpUrl: false,
        issue: "none",
      };
    } catch {
      return {
        liveUrl: null,
        isLiveServing: true,
        isHttpsUrl: false,
        isLanHttpUrl: false,
        issue: "public-non-https",
      };
    }
  }

  if (status.mode === "lan") {
    const rawLan = typeof status.lan_address === "string" ? status.lan_address.trim() : "";
    if (!rawLan || isLoopbackOrUnspecifiedHost(rawLan)) {
      // Never fall back to `gateway.url` (typically 127.0.0.1 loopback) for a phone QR/copy action.
      return {
        liveUrl: null,
        isLiveServing: true,
        isHttpsUrl: false,
        isLanHttpUrl: false,
        issue: "lan-missing",
      };
    }
    const hostPart = formatHostForUrl(rawLan);
    const candidate = status.port === 80 ? `http://${hostPart}` : `http://${hostPart}:${status.port}`;
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol !== "http:" || isLoopbackOrUnspecifiedHost(parsed.hostname)) {
        return {
          liveUrl: null,
          isLiveServing: true,
          isHttpsUrl: false,
          isLanHttpUrl: false,
          issue: "lan-missing",
        };
      }
      return {
        liveUrl: candidate,
        isLiveServing: true,
        isHttpsUrl: false,
        isLanHttpUrl: true,
        issue: "none",
      };
    } catch {
      return {
        liveUrl: null,
        isLiveServing: true,
        isHttpsUrl: false,
        isLanHttpUrl: false,
        issue: "lan-missing",
      };
    }
  }

  return { liveUrl: null, isLiveServing: false, isHttpsUrl: false, isLanHttpUrl: false, issue: "disabled" };
}

function resolveBestCoreVersion(
  healthVersion: unknown,
  statusVersion: unknown,
): { version: string | null; parsed: [number, number, number] | null } {
  const candidates = [healthVersion, statusVersion]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .map((value) => value.trim());

  for (const candidate of candidates) {
    const parsed = parseSemverTriplet(candidate);
    if (parsed) return { version: candidate, parsed };
  }
  return { version: candidates[0] ?? null, parsed: null };
}

export function buildMobileAccessReport(
  raw: MobileAccessRawSnapshot,
  checkedAt = Date.now(),
): MobileAccessDiagnosticsReport {
  const sanitizedWebapp = raw.webappAccess ? sanitizeWebappAccessStatus(raw.webappAccess) : { status: null, error: raw.webappAccessError };
  const effectiveWebapp = sanitizedWebapp.status;
  const effectiveWebappError = sanitizedWebapp.error ?? raw.webappAccessError;

  const addr = resolveShareableMobileAddress(effectiveWebapp, effectiveWebappError);
  const username =
    typeof effectiveWebapp?.basic_auth_username === "string" && effectiveWebapp.basic_auth_username.trim()
      ? effectiveWebapp.basic_auth_username.trim()
      : null;

  const { version: coreVersion, parsed: parsedVersion } = resolveBestCoreVersion(
    raw.health?.version,
    raw.status?.version,
  );
  const minVersion = parseSemverTriplet(MIN_MOBILE_CORE_VERSION)!;

  let versionItem: MobileDiagnosticItem;
  if (!parsedVersion) {
    versionItem = {
      id: "core-version",
      title: "Core 内核版本",
      level: "warn",
      badge: coreVersion ? `版本 ${coreVersion}` : "未识别",
      summary: coreVersion
        ? `当前内核返回版本为 ${coreVersion}，未能解析为标准版本号。`
        : "暂时无法读取本机 Core 版本号。",
      detail:
        "官方手机 App 会按版本识别网关能力；缺少有效版本戳时，App 可能误提示需要更新 Hermes。请确认托管内核已正常启动。",
    };
  } else if (compareSemverTriplet(parsedVersion, minVersion) >= 0) {
    versionItem = {
      id: "core-version",
      title: "Core 内核版本",
      level: "pass",
      badge: `v${coreVersion}`,
      summary: `本机 Core 版本 ${coreVersion} 满足 ≥ ${MIN_MOBILE_CORE_VERSION} 要求。`,
      detail: "此项仅确认电脑本机内核版本满足条件，不代表手机已建立连接。",
    };
  } else {
    versionItem = {
      id: "core-version",
      title: "Core 内核版本",
      level: "fail",
      badge: `v${coreVersion} 偏低`,
      summary: `当前 Core 版本为 ${coreVersion}，低于官方手机直连要求（≥ ${MIN_MOBILE_CORE_VERSION}）。`,
      detail: "请先在「内核管理」升级托管内核至 1.0.3 或更高版本后再连接官方手机 App。",
    };
  }

  const safeProviders = Array.isArray(raw.authProviders)
    ? raw.authProviders.filter(
        (item): item is MobileAuthProvider =>
          isRecord(item) && typeof item.name === "string" && item.name.trim().length > 0,
      )
    : [];
  const providerSupportsPassword = safeProviders.some(
    (provider) => provider.name === "basic" && provider.supports_password !== false,
  );
  const statusHasBasic = Boolean(
    raw.status?.auth_required &&
      Array.isArray(raw.status.auth_providers) &&
      raw.status.auth_providers.includes("basic"),
  );
  const basicAuthReady = providerSupportsPassword || statusHasBasic || addr.isLiveServing;

  let authItem: MobileDiagnosticItem;
  if (basicAuthReady) {
    authItem = {
      id: "auth-provider",
      title: "账号密码鉴权（basic）",
      level: "pass",
      badge: "已就绪",
      summary: username
        ? `密码登录（basic）已启用，当前登录用户名：${username}。`
        : "密码登录（basic）已就绪，可用于官方 App 的 Password 直连模式。",
      detail:
        "在官方 App 中选择 Direct → Password 并输入此处设置的用户名和密码，不要填写模型 API Key；App 的 Token 栏仅面向特定部署令牌。",
    };
  } else if (raw.authProvidersStatus === "error" && !raw.status) {
    authItem = {
      id: "auth-provider",
      title: "账号密码鉴权（basic）",
      level: "warn",
      badge: "探测失败",
      summary: "暂时无法读取鉴权提供者状态。",
      detail: "请确认本机网关正在运行，然后点击右上角「重新检测」。",
    };
  } else {
    authItem = {
      id: "auth-provider",
      title: "账号密码鉴权（basic）",
      level: "warn",
      badge: "未配置",
      summary: "当前尚未启用密码登录（basic）。",
      detail:
        "官方手机 App 密码直连与中文网页版共用远程访问的用户名与密码。请先前往「远程网页访问」设置密码并启用服务。",
    };
  }

  let addressItem: MobileDiagnosticItem;
  if (addr.isHttpsUrl && addr.liveUrl) {
    addressItem = {
      id: "address-tls",
      title: "HTTPS 地址与网络可达性",
      level: "pass",
      badge: "HTTPS 已核验",
      summary: `本机侧已核验推荐 HTTPS 地址：${addr.liveUrl}`,
      detail:
        "仅说明电脑端已核验监听与 HTTPS 配置，请以手机实测发消息为准。反向代理需正确转发 HTTPS 来源、/api/ws WebSocket 升级以及 hermes-gateway-v1 / hermes-gateway-ticket.* 子协议，并避免在日志中记录查询票据；若手机开启 VPN 或代理（tun0 接管流量），请确认未拦截目标地址。",
    };
  } else if (addr.isLanHttpUrl && addr.liveUrl) {
    addressItem = {
      id: "address-tls",
      title: "HTTPS 地址与网络可达性",
      level: "warn",
      badge: "局域网 HTTP",
      summary: `当前启用了局域网纯 HTTP 地址：${addr.liveUrl}`,
      detail:
        "实测中，手机开启 VPN 或代理工具（tun0 路由接管）时，局域网纯 HTTP 请求可能在收到响应前被中途断开。推荐改用 Tailscale Serve 或受信任的 HTTPS 反向代理；若仅在局域网测试，请先将局域网网段加入代理直连规则。",
    };
  } else if (addr.issue === "lan-missing") {
    addressItem = {
      id: "address-tls",
      title: "HTTPS 地址与网络可达性",
      level: "warn",
      badge: "局域网地址不可用",
      summary: "已启用局域网监听，但当前未检测到可用的局域网 IP 地址，已隐藏手机复制与扫码入口。",
      detail:
        "本机回环地址 127.0.0.1 无法被另一台手机访问。请检查电脑 Wi-Fi / 局域网连接后重新检测，或改用 Tailscale Serve / 受信任的 HTTPS 反向代理。",
    };
  } else if (addr.issue === "public-non-https") {
    addressItem = {
      id: "address-tls",
      title: "HTTPS 地址与网络可达性",
      level: "warn",
      badge: "地址需为 HTTPS",
      summary: "自定义远程访问（public）地址必须为有效的 https:// 外部地址，当前配置未通过校验，已隐藏复制与扫码入口。",
      detail:
        "请前往「远程网页访问」将自定义地址更正为受信任的 https:// 域名（非本机回环地址），以符合官方手机 App 默认 TLS 安全校验。",
    };
  } else if (addr.issue === "restart-required") {
    addressItem = {
      id: "address-tls",
      title: "HTTPS 地址与网络可达性",
      level: "warn",
      badge: "待重启生效",
      summary: "远程网页访问配置已变更，需重启托管 Gateway 后才会生效。",
      detail: "请前往「远程网页访问」完成重启并等待运行态核验通过，本页面不会自动开放端口。",
    };
  } else if (addr.issue === "malformed") {
    addressItem = {
      id: "address-tls",
      title: "HTTPS 地址与网络可达性",
      level: "warn",
      badge: "状态异常",
      summary: "远程网页访问状态接口返回了不完整或异常的数据，已隐藏连接地址与二维码。",
      detail: "请点击「重新检测」或前往「远程网页访问」确认托管网关运行状态。",
    };
  } else if (addr.issue === "unverified") {
    addressItem = {
      id: "address-tls",
      title: "HTTPS 地址与网络可达性",
      level: "warn",
      badge: "未核验",
      summary: "当前环境未能核验托管远程网页访问地址。",
      detail:
        "请在本机原生桌面端的「远程网页访问」检查监听与地址设置。切勿把本机回环地址 127.0.0.1 交给另一台手机填写；官方 App 默认拒绝不受信任的自签证书，推荐使用 Tailscale Serve 或受信任的 HTTPS 反向代理。",
    };
  } else {
    addressItem = {
      id: "address-tls",
      title: "HTTPS 地址与网络可达性",
      level: "warn",
      badge: "未启用",
      summary: "当前尚未启用远程访问地址（未自动开放公网端口）。",
      detail:
        "请先前往「远程网页访问」启用访问。为避免手机 VPN / 代理（tun0）阻断局域网 HTTP，并满足官方 App 默认 TLS 校验，优先推荐使用 Tailscale Serve 或受信任的 HTTPS 反向代理。",
    };
  }

  const profiles =
    raw.profiles && raw.profiles.length > 0
      ? raw.profiles
      : extractNames(raw.status?.profiles);

  const profilesItem: MobileDiagnosticItem =
    profiles.length > 0
      ? {
          id: "profiles",
          title: "多档案可访问性（Agents）",
          level: "pass",
          badge: `${profiles.length} 个档案`,
          summary: `电脑端可读取 ${profiles.length} 个档案：${profiles.join("、")}。`,
          detail:
            "一次密码登录后，手机端 Choose Agents 会列出可显示的档案。该项仅确认本机档案列表可读，不代表手机端已完成同步。",
        }
      : {
          id: "profiles",
          title: "多档案可访问性（Agents）",
          level: "warn",
          badge: "未读取",
          summary: "暂时未能读取本机档案列表。",
          detail: "请确认本机网关服务正常后重试检测。",
        };

  const pushState =
    raw.pluginsHubState === "ok"
      ? findRuntimePushPlugin(raw.pluginsHub)
      : { installed: false, enabled: false };
  let pushItem: MobileDiagnosticItem;
  if (raw.pluginsHubState === "ok" && pushState.installed) {
    pushItem = {
      id: "push-plugin",
      title: "手机离线推送插件",
      level: "info",
      badge: pushState.enabled ? "已安装" : "已安装未启用",
      summary: pushState.enabled
        ? `已检测到手机通知插件（${MOBILE_PUSH_PLUGIN_NAME}），聊天与审批不依赖推送插件。`
        : `已检测到手机通知插件（${MOBILE_PUSH_PLUGIN_NAME}），但当前未处于启用状态；聊天与审批仍可正常使用，暂不支持手机离线推送。`,
      detail:
        "离线推送送达还取决于手机系统通知权限、设备配对以及推送中继网络可达性，请勿仅凭插件存在默认推送已可用。",
    };
  } else if (raw.pluginsHubState === "ok") {
    pushItem = {
      id: "push-plugin",
      title: "手机离线推送插件",
      level: "info",
      badge: "未安装",
      summary: `当前未安装手机通知插件（${MOBILE_PUSH_PLUGIN_NAME}），聊天与审批仍可正常使用，暂不支持手机离线推送。`,
      detail:
        "插件状态与聊天能力相互独立。桌面打包版未预置手机离线推送插件，请勿在禁用在线下载的环境里照搬 App 中的在线安装命令。",
    };
  } else if (raw.pluginsHubState === "not_found") {
    pushItem = {
      id: "push-plugin",
      title: "手机离线推送插件",
      level: "info",
      badge: "旧版接口未返回",
      summary: `当前内核未提供插件中心接口（HTTP 404），暂无法核查手机通知插件（${MOBILE_PUSH_PLUGIN_NAME}）状态；聊天与审批仍可正常使用，暂不支持手机离线推送。`,
      detail:
        "较旧内核可能未挂载插件中心接口。桌面打包版不支持按 App 提示在线安装该插件。",
    };
  } else {
    pushItem = {
      id: "push-plugin",
      title: "手机离线推送插件",
      level: "warn",
      badge: "暂时无法核查",
      summary: `插件列表接口请求失败，暂时无法核查手机通知插件（${MOBILE_PUSH_PLUGIN_NAME}）是否安装；聊天与审批不依赖推送插件。`,
      detail:
        "本次未能成功读取本机插件清单（可能是鉴权失效、服务报错或内核离线），请确认网关状态后点击「重新检测」。桌面打包版不支持按 App 提示在线安装该插件。",
    };
  }

  return {
    checkedAt,
    webappStatus: effectiveWebapp,
    liveUrl: addr.liveUrl,
    addressIssue: addr.issue,
    isLiveServing: addr.isLiveServing,
    isHttpsUrl: addr.isHttpsUrl,
    isLanHttpUrl: addr.isLanHttpUrl,
    username,
    coreVersion,
    profiles,
    pushPluginInstalled: pushState.installed,
    pushPluginEnabled: pushState.enabled,
    items: [versionItem, authItem, addressItem, profilesItem, pushItem],
  };
}

export interface FetchMobileDiagnosticsOptions {
  signal?: AbortSignal;
  canFetchWebappAccess?: boolean;
}

export async function fetchMobileAccessDiagnostics(
  options: FetchMobileDiagnosticsOptions = {},
): Promise<MobileAccessDiagnosticsReport> {
  const { signal, canFetchWebappAccess = true } = options;

  const [webappRes, healthRes, statusRes, providersRes, profilesRes, pluginsHubRes] =
    await Promise.allSettled([
      canFetchWebappAccess ? fetchWebappAccessStatus() : Promise.resolve(null),
      fetchJSON<unknown>("/api/health", { signal }),
      fetchJSON<unknown>("/api/status", { signal }),
      fetchJSON<unknown>("/api/auth/providers", { signal }),
      fetchJSON<unknown>("/api/profiles", { signal }),
      fetchJSON<unknown>("/api/dashboard/plugins/hub", { signal }),
    ]);

  let webappAccess: WebappAccessStatus | null = null;
  let webappAccessError: string | null = null;
  if (webappRes.status === "fulfilled") {
    const parsed = sanitizeWebappAccessStatus(webappRes.value);
    webappAccess = parsed.status;
    webappAccessError = parsed.error;
  } else {
    webappAccessError =
      webappRes.reason instanceof Error ? webappRes.reason.message : "unavailable";
  }

  let authProviders: MobileAuthProvider[] | null = null;
  let authProvidersStatus: MobileAccessRawSnapshot["authProvidersStatus"] = "unconfigured";
  if (providersRes.status === "fulfilled") {
    const parsed = sanitizeAuthProviders(providersRes.value);
    authProviders = parsed.providers;
    authProvidersStatus = parsed.status;
  } else if (isHttpStatusError(providersRes.reason, 503)) {
    authProviders = [];
    authProvidersStatus = "unconfigured";
  } else {
    authProviders = null;
    authProvidersStatus = "error";
  }

  let pluginsHub: MobileAccessRawSnapshot["pluginsHub"] = null;
  let pluginsHubState: PluginsHubReadState = "error";
  if (pluginsHubRes.status === "fulfilled") {
    const parsed = sanitizePluginsHub(pluginsHubRes.value);
    pluginsHub = parsed.hub;
    pluginsHubState = parsed.state;
  } else if (isHttpStatusError(pluginsHubRes.reason, 404)) {
    pluginsHubState = "not_found";
  } else {
    pluginsHubState = "error";
  }

  const profiles =
    profilesRes.status === "fulfilled" && isRecord(profilesRes.value)
      ? extractNames(profilesRes.value.profiles)
      : null;

  const raw: MobileAccessRawSnapshot = {
    webappAccess,
    webappAccessError,
    health: healthRes.status === "fulfilled" ? sanitizeHealth(healthRes.value) : null,
    status: statusRes.status === "fulfilled" ? sanitizeStatus(statusRes.value) : null,
    authProviders,
    authProvidersStatus,
    profiles,
    pluginsHub,
    pluginsHubState,
  };

  return buildMobileAccessReport(raw);
}
