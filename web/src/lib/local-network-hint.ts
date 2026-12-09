import { detectHostOS, type HostOS } from "./runtime";

/**
 * macOS 15+ 的「本地网络」隐私权限：用户在首次弹窗里点了「不允许」后，
 * App（及其内核子进程）访问局域网地址只会得到 `No route to host`
 * （EHOSTUNREACH，errno 65），看不出是权限问题。遇到这种错误且目标是
 * 私有网段地址时，补一句去系统设置打开权限的指引。
 */
export const LOCAL_NETWORK_PERMISSION_HINT =
  "macOS 可能拦截了本地网络访问：请到「系统设置 → 隐私与安全性 → 本地网络」打开 Hermes，然后重试。";

const NO_ROUTE_PATTERN = /no route to host|EHOSTUNREACH|errno\s*65\b|os error 65\b/i;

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

/** 局域网地址：RFC 1918、链路本地、IPv6 ULA / 链路本地，以及 mDNS 的 `.local`。 */
export function isLocalNetworkHost(baseUrl: string | null | undefined): boolean {
  if (!baseUrl) return false;
  let host: string;
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  return isPrivateIPv4(host) || isPrivateIPv6(host) || host.endsWith(".local");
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
