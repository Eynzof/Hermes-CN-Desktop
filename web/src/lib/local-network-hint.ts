import { detectHostOS, runtime, type HostOS } from "./runtime";

/**
 * macOS 15+ 的「本地网络」隐私权限：用户在首次弹窗里点了「不允许」后，
 * App（及其内核子进程）访问局域网地址只会得到 `No route to host`
 * （EHOSTUNREACH，errno 65），看不出是权限问题。遇到这种错误且目标是
 * 私有网段地址时，补一句去系统设置打开权限的指引。
 */
export const LOCAL_NETWORK_PERMISSION_HINT =
  "macOS 可能拦截了本地网络访问：请到「系统设置 → 隐私与安全性 → 本地网络」打开 Hermes，然后重试。";

export const MACOS_LOCAL_NETWORK_SETTINGS_URL =
  "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_LocalNetwork";

export const MACOS_LOCAL_NETWORK_CHAT_TITLE =
  "无法访问局域网模型服务（可能被 macOS 本地网络权限拦截）";

export const MACOS_LOCAL_NETWORK_CHAT_HINT =
  "请前往「系统设置 → 隐私与安全性 → 本地网络」，开启 Hermes Agent CN Desktop 的本地网络权限，授权后重启应用再重试。";

const NO_ROUTE_PATTERN = /no route to host|EHOSTUNREACH|errno\s*65\b|os error 65\b/i;
const LAN_CONNECT_ERROR_PATTERN =
  /operation not permitted|permission denied|\beperm\b|errno\s*1\b|network is unreachable|\benetunreach\b|errno\s*51\b|connect(?:ion)?\s*(?:error|failed|refused|reset|aborted)|connecterror|failed to connect|无法连接|连接失败/i;
const URL_IN_TEXT_PATTERN = /https?:\/\/[^\s)"'<>]+/gi;
const IPV4_IN_TEXT_PATTERN = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const MDNS_HOST_PATTERN = /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.local\b/gi;

function isPrivateIPv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part))) return false;
  const [a, b] = parts.map(Number);
  if (a > 255 || b > 255) return false;
  return a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254);
}

function isPrivateIPv6(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (!bare.includes(":")) return false;
  return /^f[cd][0-9a-f]{0,2}:/.test(bare) || /^fe[89ab][0-9a-f]?:/.test(bare);
}

function isLocalNetworkHostname(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  if (!normalized) return false;
  return isPrivateIPv4(normalized) || isPrivateIPv6(normalized) || normalized.endsWith(".local");
}

function extractHostsFromText(message: string): string[] {
  const hosts = new Set<string>();
  for (const match of message.matchAll(URL_IN_TEXT_PATTERN)) {
    try {
      const host = new URL(match[0]).hostname.toLowerCase();
      if (host) hosts.add(host);
    } catch {
      // Ignore malformed URL fragments in error logs.
    }
  }
  for (const match of message.matchAll(IPV4_IN_TEXT_PATTERN)) {
    hosts.add(match[0].toLowerCase());
  }
  for (const match of message.matchAll(MDNS_HOST_PATTERN)) {
    hosts.add(match[0].toLowerCase());
  }
  return [...hosts];
}

/** 局域网地址：RFC 1918、链路本地、IPv6 ULA / 链路本地，以及 mDNS 的 `.local`。 */
export function isLocalNetworkHost(baseUrl: string | null | undefined): boolean {
  if (!baseUrl) return false;
  let host: string;
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  return isLocalNetworkHostname(host);
}

/**
 * 聊天流错误文本中是否命中 macOS 桌面端「本地网络权限」拦截特征：
 * - 命中 `Errno 65` / `No route to host` / `EHOSTUNREACH` / `os error 65`（且未指向明确公网地址）；
 * - 或错误文本 / baseUrl 指向局域网私网地址且发生连接/权限错误。
 */
export function isMacOsLocalNetworkChatError(
  message: string | null | undefined,
  options: {
    os?: HostOS;
    isDesktop?: boolean;
    baseUrl?: string | null;
  } = {},
): boolean {
  const os = options.os ?? detectHostOS();
  const isDesktop = options.isDesktop ?? runtime.platform !== "web";
  if (os !== "macos" || !isDesktop || !message) return false;

  if (options.baseUrl) {
    if (!isLocalNetworkHost(options.baseUrl)) return false;
    return NO_ROUTE_PATTERN.test(message) || LAN_CONNECT_ERROR_PATTERN.test(message);
  }

  const hosts = extractHostsFromText(message);
  const hasLanHost = hosts.some(isLocalNetworkHostname);
  const hasOnlyPublicHosts = hosts.length > 0 && !hasLanHost;

  if (NO_ROUTE_PATTERN.test(message)) {
    return !hasOnlyPublicHosts;
  }
  if (hasLanHost && LAN_CONNECT_ERROR_PATTERN.test(message)) {
    return true;
  }
  return false;
}

/** 返回需要追加给用户的权限指引；不适用时返回 null。 */
export function localNetworkPermissionHint(
  message: string | null | undefined,
  baseUrl: string | null | undefined,
  os: HostOS = detectHostOS(),
): string | null {
  if (os !== "macos" || !message || !NO_ROUTE_PATTERN.test(message)) return null;
  return isLocalNetworkHost(baseUrl) ? LOCAL_NETWORK_PERMISSION_HINT : null;
}

/** 在错误文本后追加权限指引（不适用时原样返回）。 */
export function withLocalNetworkHint(
  text: string,
  rawMessage: string | null | undefined,
  baseUrl: string | null | undefined,
  os?: HostOS,
): string {
  const hint = localNetworkPermissionHint(rawMessage, baseUrl, os);
  return hint ? `${text}。${hint}` : text;
}
