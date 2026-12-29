import { fetchJSON } from "@/lib/transport";
import {
  fetchWebappAccessStatus,
  resolveLiveWebappUrl,
  verifyWebappServing,
  type WebappAccessStatus,
} from "@/lib/webapp-access-api";

export const MIN_MOBILE_CORE_VERSION = "1.0.3";
export const MOBILE_PUSH_PLUGIN_NAME = "hermes-mobile-app-connector";

export type DiagnosticLevel = "pass" | "warn" | "fail" | "info";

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
  pluginsHubUnavailable: boolean;
}

export interface MobileAccessDiagnosticsReport {
  checkedAt: number;
  webappStatus: WebappAccessStatus | null;
  liveUrl: string | null;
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

function extractNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const names: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item.trim()) {
      names.push(item.trim());
    } else if (item && typeof item === "object" && typeof (item as { name?: unknown }).name === "string") {
      const name = ((item as { name: string }).name).trim();
      if (name) names.push(name);
    }
  }
  return Array.from(new Set(names));
}

function findPushPlugin(
  hub: MobileAccessRawSnapshot["pluginsHub"],
): { installed: boolean; enabled: boolean } {
  if (!hub) return { installed: false, enabled: false };
  const list = Array.isArray(hub.plugins) ? hub.plugins : [];
  const match = list.find((entry) => entry?.name === MOBILE_PUSH_PLUGIN_NAME);
  if (match) {
    const status = String(match.runtime_status ?? "").toLowerCase();
    const enabled = status === "enabled" || status === "active" || status === "running";
    return { installed: true, enabled };
  }
  const orphans = Array.isArray(hub.orphan_dashboard_plugins) ? hub.orphan_dashboard_plugins : [];
  if (orphans.some((entry) => entry?.name === MOBILE_PUSH_PLUGIN_NAME)) {
    return { installed: true, enabled: true };
  }
  return { installed: false, enabled: false };
}

export function buildMobileAccessReport(
  raw: MobileAccessRawSnapshot,
  checkedAt = Date.now(),
): MobileAccessDiagnosticsReport {
  const isLiveServing = verifyWebappServing(raw.webappAccess, "basic");
  const liveUrl = resolveLiveWebappUrl(raw.webappAccess);
  const isHttpsUrl = Boolean(liveUrl && liveUrl.startsWith("https://"));
  const isLanHttpUrl = Boolean(liveUrl && liveUrl.startsWith("http://"));
  const username = raw.webappAccess?.basic_auth_username?.trim() || null;

  const coreVersion =
    (typeof raw.health?.version === "string" && raw.health.version.trim()) ||
    (typeof raw.status?.version === "string" && raw.status.version.trim()) ||
    null;
  const parsedVersion = parseSemverTriplet(coreVersion);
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

  const providerSupportsPassword = Boolean(
    raw.authProviders?.some(
      (provider) => provider.name === "basic" && provider.supports_password !== false,
    ),
  );
  const statusHasBasic = Boolean(
    raw.status?.auth_required &&
      Array.isArray(raw.status.auth_providers) &&
      raw.status.auth_providers.includes("basic"),
  );
  const basicAuthReady = providerSupportsPassword || statusHasBasic || isLiveServing;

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
  if (isLiveServing && isHttpsUrl && liveUrl) {
    addressItem = {
      id: "address-tls",
      title: "HTTPS 地址与网络可达性",
      level: "pass",
      badge: "HTTPS 已核验",
      summary: `本机侧已核验推荐 HTTPS 地址：${liveUrl}`,
      detail:
        "仅说明电脑端已核验监听与 HTTPS 配置，请以手机实测发消息为准。反向代理需正确转发 HTTPS 来源、/api/ws WebSocket 升级以及 hermes-gateway-v1 / hermes-gateway-ticket.* 子协议，并避免在日志中记录查询票据；若手机开启 VPN 或代理（tun0 接管流量），请确认未拦截目标地址。",
    };
  } else if (isLiveServing && isLanHttpUrl && liveUrl) {
    addressItem = {
      id: "address-tls",
      title: "HTTPS 地址与网络可达性",
      level: "warn",
      badge: "局域网 HTTP",
      summary: `当前启用了局域网纯 HTTP 地址：${liveUrl}`,
      detail:
        "实测中，手机开启 VPN 或代理工具（tun0 路由接管）时，局域网纯 HTTP 请求可能在收到响应前被中途断开。推荐改用 Tailscale Serve 或受信任的 HTTPS 反向代理；若仅在局域网测试，请先将局域网网段加入代理直连规则。",
    };
  } else if (raw.webappAccess?.restart_required) {
    addressItem = {
      id: "address-tls",
      title: "HTTPS 地址与网络可达性",
      level: "warn",
      badge: "待重启生效",
      summary: "远程网页访问配置已变更，需重启托管 Gateway 后才会生效。",
      detail: "请前往「远程网页访问」完成重启并等待运行态核验通过，本页面不会自动开放端口。",
    };
  } else if (raw.webappAccessError) {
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

  const pushState = findPushPlugin(raw.pluginsHub);
  let pushItem: MobileDiagnosticItem;
  if (pushState.installed) {
    pushItem = {
      id: "push-plugin",
      title: "手机离线推送插件",
      level: "info",
      badge: pushState.enabled ? "已安装" : "已安装未启用",
      summary: pushState.enabled
        ? `已检测到手机通知插件（${MOBILE_PUSH_PLUGIN_NAME}），聊天与审批不依赖推送插件。`
        : `已检测到手机通知插件（${MOBILE_PUSH_PLUGIN_NAME}），但当前未处于启用状态；聊天与审批仍可正常使用。`,
      detail:
        "离线推送送达还取决于手机系统通知权限、设备配对以及推送中继网络可达性，请勿仅凭插件存在默认推送已可用。",
    };
  } else if (raw.pluginsHubUnavailable) {
    pushItem = {
      id: "push-plugin",
      title: "手机离线推送插件",
      level: "info",
      badge: "暂不支持离线推送",
      summary: `当前未安装手机通知插件（${MOBILE_PUSH_PLUGIN_NAME}），聊天与审批仍可正常使用，暂不支持手机离线推送。`,
      detail:
        "当前内核未返回插件中心列表（可能是较旧内核或接口未挂载），已按未安装降级提示。桌面打包版不支持按 App 提示在线安装该插件。",
    };
  } else {
    pushItem = {
      id: "push-plugin",
      title: "手机离线推送插件",
      level: "info",
      badge: "未安装",
      summary: `当前未安装手机通知插件（${MOBILE_PUSH_PLUGIN_NAME}），聊天与审批仍可正常使用，暂不支持手机离线推送。`,
      detail:
        "插件状态与聊天能力相互独立。桌面打包版未预置手机离线推送插件，请勿在禁用在线下载的环境里照搬 App 中的在线安装命令。",
    };
  }

  return {
    checkedAt,
    webappStatus: raw.webappAccess,
    liveUrl,
    isLiveServing,
    isHttpsUrl,
    isLanHttpUrl,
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
      fetchJSON<MobileAccessRawSnapshot["health"]>("/api/health", { signal }),
      fetchJSON<MobileAccessRawSnapshot["status"]>("/api/status", { signal }),
      fetchJSON<{ providers?: MobileAuthProvider[] }>("/api/auth/providers", { signal }),
      fetchJSON<{ profiles?: unknown[] }>("/api/profiles", { signal }),
      fetchJSON<MobileAccessRawSnapshot["pluginsHub"]>("/api/dashboard/plugins/hub", { signal }),
    ]);

  const webappAccess = webappRes.status === "fulfilled" ? webappRes.value : null;
  const webappAccessError =
    webappRes.status === "rejected"
      ? webappRes.reason instanceof Error
        ? webappRes.reason.message
        : "unavailable"
      : null;

  let authProviders: MobileAuthProvider[] | null = null;
  let authProvidersStatus: MobileAccessRawSnapshot["authProvidersStatus"] = "unconfigured";
  if (providersRes.status === "fulfilled") {
    authProviders = Array.isArray(providersRes.value?.providers) ? providersRes.value.providers : [];
    authProvidersStatus = authProviders.length > 0 ? "ok" : "unconfigured";
  } else if (isHttpStatusError(providersRes.reason, 503)) {
    authProviders = [];
    authProvidersStatus = "unconfigured";
  } else {
    authProviders = null;
    authProvidersStatus = "error";
  }

  const raw: MobileAccessRawSnapshot = {
    webappAccess,
    webappAccessError,
    health: healthRes.status === "fulfilled" ? healthRes.value : null,
    status: statusRes.status === "fulfilled" ? statusRes.value : null,
    authProviders,
    authProvidersStatus,
    profiles: profilesRes.status === "fulfilled" ? extractNames(profilesRes.value?.profiles) : null,
    pluginsHub: pluginsHubRes.status === "fulfilled" ? pluginsHubRes.value : null,
    pluginsHubUnavailable: pluginsHubRes.status === "rejected",
  };

  return buildMobileAccessReport(raw);
}
