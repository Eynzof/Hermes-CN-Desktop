import type {
  CoreNetworkProxyConflictSource,
  NetworkProxyMode,
  NetworkProxyProbeRoute,
  NetworkProxyProbeStatus,
  NetworkProxyProbeTarget,
  NetworkProxyProtocol,
} from "@hermes/protocol";
import type { NetworkProxyConfig, NetworkProxyStatus } from "@/lib/tauri-bridge";

export type ManualProxyScheme = NetworkProxyConfig["manual"]["scheme"];

export interface ManualProxyDraft {
  scheme: ManualProxyScheme;
  host: string;
  port: string;
}

export const DEFAULT_MANUAL_PROXY: NetworkProxyConfig["manual"] = {
  scheme: "http",
  host: "127.0.0.1",
  port: 7890,
  credentialRef: null,
};

export const DEFAULT_NETWORK_PROXY_CONFIG: NetworkProxyConfig = {
  schemaVersion: 1,
  mode: "system",
  manual: { ...DEFAULT_MANUAL_PROXY },
  bypass: [],
};

export const PROXY_MODE_OPTIONS: ReadonlyArray<{
  value: NetworkProxyMode;
  label: string;
  summary: string;
}> = [
  {
    value: "system",
    label: "跟随系统",
    summary: "自动读取系统静态代理或环境变量，不改动现有网络策略。",
  },
  {
    value: "manual",
    label: "手动配置",
    summary: "为桌面端受控请求与受管内核指定无鉴权代理地址。",
  },
  {
    value: "direct",
    label: "直连",
    summary: "桌面端与受管内核跳过显式代理，直接访问外部网络。",
  },
];

export const MANUAL_SCHEME_OPTIONS: ReadonlyArray<{
  value: ManualProxyScheme;
  label: string;
}> = [
  { value: "http", label: "HTTP" },
  { value: "https", label: "HTTPS" },
  { value: "socks5", label: "SOCKS5" },
];

export const PROXY_TEST_TARGETS: ReadonlyArray<{
  value: NetworkProxyProbeTarget;
  label: string;
  endpointLabel: string;
}> = [
  { value: "duckduckgo", label: "DuckDuckGo", endpointLabel: "https://duckduckgo.com/" },
  { value: "xai", label: "xAI API", endpointLabel: "https://api.x.ai/" },
];

export const FIXED_LOOPBACK_BYPASS_NOTE =
  "本机回环（localhost、127.0.0.0/8、::1）与内网本地模型（Ollama、LM Studio 等）始终直连，不受手动代理影响。";

export type ProxyValidationErrorCode =
  | "proxy_auth_unsupported"
  | "proxy_invalid_host"
  | "proxy_invalid_port"
  | "proxy_invalid_bypass"
  | "proxy_invalid_scheme";

export type SmartAddressParseResult =
  | {
      ok: true;
      scheme?: ManualProxyScheme;
      host: string;
      port?: string;
    }
  | {
      ok: false;
      code: ProxyValidationErrorCode;
      message: string;
    };

export type ManualDraftValidationResult =
  | {
      ok: true;
      manual: NetworkProxyConfig["manual"];
    }
  | {
      ok: false;
      field: "scheme" | "host" | "port";
      code: ProxyValidationErrorCode;
      message: string;
    };

export type BypassParseResult =
  | { ok: true; entries: string[] }
  | { ok: false; code: "proxy_invalid_bypass" | "proxy_auth_unsupported"; message: string };

export type ConfigBuildResult =
  | { ok: true; config: NetworkProxyConfig }
  | {
      ok: false;
      field: "scheme" | "host" | "port" | "bypass";
      code: ProxyValidationErrorCode;
      message: string;
    };

const MAX_HOST_LENGTH = 1024;
const MAX_DOMAIN_LENGTH = 253;
const MAX_BYPASS_ENTRIES = 128;

function hasWhitespaceOrControl(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return /\s/.test(value);
}

function isCanonicalIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return false;
    const value = Number(part);
    if (!Number.isInteger(value) || value < 0 || value > 255) return false;
  }
  return true;
}

function isNumericLookingHost(host: string): boolean {
  const parts = host.split(".");
  return parts.length > 0 && parts.every((part) => /^(?:0[xX][0-9a-fA-F]+|\d+)$/.test(part));
}

function parseIpv6Literal(raw: string): boolean {
  if (!raw || !raw.includes(":") || raw.includes("%")) return false;
  const halves = raw.split("::");
  if (halves.length > 2) return false;

  const parseSegment = (segment: string): number | null => {
    if (!segment) return 0;
    const tokens = segment.split(":");
    let count = 0;
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i]!;
      if (i === tokens.length - 1 && token.includes(".")) {
        if (!isCanonicalIpv4(token)) return null;
        count += 2;
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(token)) return null;
        count += 1;
      }
    }
    return count;
  };

  const leftCount = parseSegment(halves[0]!);
  if (leftCount === null) return false;
  if (halves.length === 1) return leftCount === 8;
  const rightCount = parseSegment(halves[1]!);
  if (rightCount === null) return false;
  return leftCount + rightCount < 8;
}

/**
 * Mirrors Rust `src/network_proxy/config.rs::normalize_host` so invalid host
 * inputs are blocked immediately before hitting IPC.
 */
export function normalizeProxyHost(raw: string): string | null {
  if (!raw || raw.length > MAX_HOST_LENGTH) return null;
  if (/[%@\\/?#]/.test(raw) || hasWhitespaceOrControl(raw)) return null;

  if (raw.startsWith("[") && raw.endsWith("]")) {
    const inner = raw.slice(1, -1);
    return parseIpv6Literal(inner) ? `[${inner.toLowerCase()}]` : null;
  }

  const host = raw.endsWith(".") ? raw.slice(0, -1) : raw;
  if (!host) return null;

  if (isCanonicalIpv4(host)) return host;
  if (isNumericLookingHost(host)) return null;

  if (host.length > MAX_DOMAIN_LENGTH) return null;
  const labels = host.split(".");
  for (const label of labels) {
    if (
      label.length < 1 ||
      label.length > 63 ||
      label.startsWith("-") ||
      label.endsWith("-") ||
      !/^[a-zA-Z0-9-]+$/.test(label)
    ) {
      return null;
    }
  }
  return host.toLowerCase();
}

export function normalizeBypassEntry(raw: string): string | null {
  if (!raw || hasWhitespaceOrControl(raw)) return null;
  if (parseIpv6Literal(raw)) return raw.toLowerCase();

  let suffix = false;
  let candidate = raw;
  if (candidate.startsWith("*.")) {
    suffix = true;
    candidate = candidate.slice(2);
  } else if (candidate.startsWith(".")) {
    suffix = true;
    candidate = candidate.slice(1);
  }

  const normalized = normalizeProxyHost(candidate);
  if (!normalized) return null;

  if (suffix) {
    if (normalized.startsWith("[") || isCanonicalIpv4(normalized)) return null;
    return `.${normalized}`;
  }
  return normalized.replace(/^\[|\]$/g, "");
}

/**
 * Parse a user-typed or pasted proxy address (`http://127.0.0.1:7890`,
 * `socks5h://127.0.0.1:10808`, `[::1]:7890`, `127.0.0.1:7890`, or plain host).
 * Never echoes the raw input back in error messages.
 */
export function parseSmartProxyAddress(raw: string): SmartAddressParseResult {
  if (raw.includes("@")) {
    return {
      ok: false,
      code: "proxy_auth_unsupported",
      message: "首版暂不支持带账号密码认证的代理，请填写无鉴权代理地址。",
    };
  }
  if (hasWhitespaceOrControl(raw)) {
    return {
      ok: false,
      code: "proxy_invalid_host",
      message: "代理地址不能包含空格或控制字符。",
    };
  }
  if (!raw) {
    return {
      ok: false,
      code: "proxy_invalid_host",
      message: "请填写代理主机地址。",
    };
  }

  let remainder = raw;
  let scheme: ManualProxyScheme | undefined;
  const schemeIdx = remainder.indexOf("://");
  if (schemeIdx !== -1) {
    const rawScheme = remainder.slice(0, schemeIdx).toLowerCase();
    if (rawScheme === "http" || rawScheme === "https") {
      scheme = rawScheme;
    } else if (rawScheme === "socks5" || rawScheme === "socks5h") {
      scheme = "socks5";
    } else {
      return {
        ok: false,
        code: "proxy_invalid_scheme",
        message: "仅支持 HTTP、HTTPS 或 SOCKS5 协议。",
      };
    }
    remainder = remainder.slice(schemeIdx + 3);
  }

  if (/[/?#\\]/.test(remainder)) {
    return {
      ok: false,
      code: "proxy_invalid_host",
      message: "代理地址只需填写主机与端口，不要包含路径、查询参数或片段。",
    };
  }

  let hostPart = remainder;
  let portPart: string | undefined;

  if (remainder.startsWith("[")) {
    const closeIdx = remainder.indexOf("]");
    if (closeIdx === -1) {
      return {
        ok: false,
        code: "proxy_invalid_host",
        message: "IPv6 代理地址请使用中括号包裹，例如 [::1]。",
      };
    }
    hostPart = remainder.slice(0, closeIdx + 1);
    const tail = remainder.slice(closeIdx + 1);
    if (tail.startsWith(":")) {
      portPart = tail.slice(1);
    } else if (tail.length > 0) {
      return {
        ok: false,
        code: "proxy_invalid_host",
        message: "代理地址格式无效，请检查主机与端口。",
      };
    }
  } else {
    const firstColon = remainder.indexOf(":");
    const lastColon = remainder.lastIndexOf(":");
    if (firstColon !== -1 && firstColon === lastColon) {
      hostPart = remainder.slice(0, firstColon);
      portPart = remainder.slice(firstColon + 1);
    }
  }

  const normalizedHost = normalizeProxyHost(hostPart);
  if (!normalizedHost) {
    return {
      ok: false,
      code: "proxy_invalid_host",
      message: "代理主机格式无效，请填写域名、标准 IPv4 或 [IPv6] 地址。",
    };
  }

  if (portPart !== undefined) {
    const portNum = parseProxyPort(portPart);
    if (portNum === null) {
      return {
        ok: false,
        code: "proxy_invalid_port",
        message: "代理端口须为 1 到 65535 之间的整数。",
      };
    }
    return { ok: true, scheme, host: normalizedHost, port: String(portNum) };
  }

  return { ok: true, scheme, host: normalizedHost };
}

export function parseProxyPort(raw: string): number | null {
  if (!/^\d{1,5}$/.test(raw)) return null;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 1 || num > 65535) return null;
  return num;
}

export function validateManualProxyDraft(draft: ManualProxyDraft): ManualDraftValidationResult {
  if (draft.host.includes("@")) {
    return {
      ok: false,
      field: "host",
      code: "proxy_auth_unsupported",
      message: "首版暂不支持带账号密码认证的代理，请填写无鉴权代理地址。",
    };
  }
  if (hasWhitespaceOrControl(draft.host)) {
    return {
      ok: false,
      field: "host",
      code: "proxy_invalid_host",
      message: "代理主机不能包含空白或控制字符。",
    };
  }
  const normalizedHost = normalizeProxyHost(draft.host);
  if (!normalizedHost) {
    return {
      ok: false,
      field: "host",
      code: "proxy_invalid_host",
      message: "代理主机格式无效，请填写域名、标准 IPv4 或 [IPv6] 地址。",
    };
  }
  const port = parseProxyPort(draft.port);
  if (port === null) {
    return {
      ok: false,
      field: "port",
      code: "proxy_invalid_port",
      message: "代理端口须为 1 到 65535 之间的整数。",
    };
  }
  return {
    ok: true,
    manual: {
      scheme: draft.scheme,
      host: normalizedHost,
      port,
      credentialRef: null,
    },
  };
}

export function parseBypassInput(raw: string): BypassParseResult {
  const entries: string[] = [];
  const pieces = raw.split(/[\r\n,]+/);
  for (const piece of pieces) {
    const trimmed = piece.trim();
    if (!trimmed) continue;
    if (trimmed.includes("@")) {
      return {
        ok: false,
        code: "proxy_auth_unsupported",
        message: "绕过规则不能包含账号凭据信息。",
      };
    }
    const normalized = normalizeBypassEntry(trimmed);
    if (!normalized) {
      return {
        ok: false,
        code: "proxy_invalid_bypass",
        message: "绕过规则存在无效条目，请填写域名、域名后缀（如 .local）或 IP 地址。",
      };
    }
    if (!entries.includes(normalized)) {
      entries.push(normalized);
    }
    if (entries.length > MAX_BYPASS_ENTRIES) {
      return {
        ok: false,
        code: "proxy_invalid_bypass",
        message: `绕过规则最多支持 ${MAX_BYPASS_ENTRIES} 条。`,
      };
    }
  }
  return { ok: true, entries };
}

export function buildNetworkProxyConfig(params: {
  mode: NetworkProxyMode;
  manualDraft: ManualProxyDraft;
  bypassText: string;
  fallbackManual?: NetworkProxyConfig["manual"];
  fallbackBypass?: readonly string[];
}): ConfigBuildResult {
  const bypassResult = parseBypassInput(params.bypassText);
  const manualCheck = validateManualProxyDraft(params.manualDraft);
  if (params.mode === "manual") {
    if (!manualCheck.ok) {
      return manualCheck;
    }
    if (!bypassResult.ok) {
      return {
        ok: false,
        field: "bypass",
        code: bypassResult.code,
        message: bypassResult.message,
      };
    }
    return {
      ok: true,
      config: {
        schemaVersion: 1,
        mode: "manual",
        manual: manualCheck.manual,
        bypass: bypassResult.entries,
      },
    };
  }

  const safeManual = manualCheck.ok
    ? manualCheck.manual
    : { ...(params.fallbackManual ?? DEFAULT_MANUAL_PROXY), credentialRef: null as null };
  const safeBypass = bypassResult.ok
    ? bypassResult.entries
    : [...(params.fallbackBypass ?? [])];

  return {
    ok: true,
    config: {
      schemaVersion: 1,
      mode: params.mode,
      manual: safeManual,
      bypass: safeBypass,
    },
  };
}

export function networkProxyConfigsEqual(a: NetworkProxyConfig, b: NetworkProxyConfig): boolean {
  if (a.schemaVersion !== b.schemaVersion || a.mode !== b.mode) return false;
  if (
    a.manual.scheme !== b.manual.scheme ||
    a.manual.host !== b.manual.host ||
    a.manual.port !== b.manual.port
  ) {
    return false;
  }
  if (a.bypass.length !== b.bypass.length) return false;
  return a.bypass.every((item, idx) => item === b.bypass[idx]);
}

export function cloneNetworkProxyConfig(config: NetworkProxyConfig): NetworkProxyConfig {
  return {
    schemaVersion: 1,
    mode: config.mode,
    manual: {
      scheme: config.manual.scheme,
      host: config.manual.host,
      port: config.manual.port,
      credentialRef: null,
    },
    bypass: [...config.bypass],
  };
}

export interface ProbeStatusPresentation {
  tone: "success" | "info" | "warning" | "danger";
  label: string;
  detail: string;
}

export function describeProbeStatus(
  status: NetworkProxyProbeStatus,
  httpStatus?: number,
): ProbeStatusPresentation {
  const codeText = typeof httpStatus === "number" ? `（HTTP ${httpStatus}）` : "";
  switch (status) {
    case "ok":
      return {
        tone: "success",
        label: "链路连通",
        detail: `已收到目标服务响应${codeText}，说明当前网络路径可达（不代表目标服务已完成账号鉴权）。`,
      };
    case "target_responded_auth_or_limit":
      return {
        tone: "info",
        label: "代理已通（目标限流或需认证）",
        detail: `代理链路已连通目标服务器${codeText}，目标站返回鉴权或限流响应，代理本身工作正常。`,
      };
    case "proxy_unreachable":
      return {
        tone: "danger",
        label: "代理不可达",
        detail: "无法连接到代理服务器，请确认代理客户端已启动且地址端口一致。",
      };
    case "protocol_mismatch":
      return {
        tone: "danger",
        label: "协议不匹配",
        detail: "代理端口返回了非预期协议，请核对是否混淆了 HTTP、HTTPS 与 SOCKS5。",
      };
    case "proxy_auth_required":
      return {
        tone: "danger",
        label: "代理需要认证",
        detail: `代理服务器要求身份验证${codeText}，首版仅支持无鉴权代理，请切换至免密端口。`,
      };
    case "tls_error":
      return {
        tone: "danger",
        label: "TLS 握手失败",
        detail: "建立加密连接失败；本机 HTTP 代理请选 HTTP 协议而非 HTTPS，并检查系统证书。",
      };
    case "timeout":
      return {
        tone: "warning",
        label: "连接超时",
        detail: "在超时窗口内未收到响应，请检查代理节点状态或上游网络。",
      };
    case "bypassed_direct":
      return {
        tone: "warning",
        label: "命中绕过规则",
        detail: "测试目标命中绕过规则，手动测试已跳过直连请求，请检查忽略列表。",
      };
    case "conflict_blocked":
      return {
        tone: "warning",
        label: "配置冲突已阻止探测",
        detail: "检测到手动环境变量、全量绕过规则或含凭据系统代理冲突，已暂停本次探测。",
      };
  }
}

export function describeProbeRoute(route: NetworkProxyProbeRoute): string {
  switch (route) {
    case "proxy":
      return "经代理";
    case "direct":
      return "直连";
    case "none":
      return "未发起出站";
  }
}

export function describeTargetLabel(target: NetworkProxyProbeTarget): string {
  return target === "duckduckgo" ? "DuckDuckGo" : "xAI API";
}

export function describeSystemSource(source: NetworkProxyStatus["system"]["source"]): string {
  switch (source) {
    case "macos":
      return "macOS 系统设置";
    case "windows":
      return "Windows 系统设置";
    case "environment":
      return "进程环境变量";
    case "mixed":
      return "系统设置与环境变量";
    case "none":
      return "未检测到系统代理";
  }
}

export function describeConflictSource(source: CoreNetworkProxyConflictSource): string {
  switch (source) {
    case "admin":
      return "管理员策略";
    case "dotenv":
      return ".env 文件";
    case "environment":
      return "进程环境变量";
    case "security":
      return "安全策略";
    default:
      return source;
  }
}

export function describeExcludedTransport(
  transport: NetworkProxyStatus["excludedTransports"][number],
): string {
  switch (transport) {
    case "tauriUpdater":
      return "壳程序自更新";
    case "webView":
      return "内置 WebView 视图";
    case "remoteGateway":
      return "远程网关出站";
    case "webSocket":
      return "WebSocket 长连接";
  }
}

export type CoreStackKey = "httpx" | "requests" | "ddgs" | "aiohttp" | "mcpHttp";

export interface CoreStackDescriptor {
  key: CoreStackKey;
  label: string;
  scope: string;
  technicalHint?: string;
  unsupportedNote?: string;
}

export const CORE_STACK_DESCRIPTORS: readonly CoreStackDescriptor[] = [
  {
    key: "httpx",
    label: "模型与核心请求",
    scope: "模型接口、Tavily、Brave、Perplexity 等核心 HTTP 链路",
    technicalHint: "底层网络栈：httpx",
  },
  {
    key: "requests",
    label: "联网检索客户端",
    scope: "xAI 检索、Exa/Firecrawl REST 及同步检索通道",
    technicalHint: "底层网络栈：requests",
  },
  {
    key: "ddgs",
    label: "免密钥搜索",
    scope: "DuckDuckGo 独立子进程检索",
    technicalHint: "底层网络栈：ddgs",
  },
  {
    key: "mcpHttp",
    label: "远程 MCP 服务",
    scope: "Streamable HTTP 与 SSE 远程 MCP 连接",
  },
  {
    key: "aiohttp",
    label: "异步消息与插件",
    scope: "消息平台接入与异步插件会话",
    technicalHint: "底层网络栈：aiohttp",
    unsupportedNote: "暂不支持托管代理，沿用既有链路",
  },
];

export function formatProtocolList(protocols: readonly NetworkProxyProtocol[]): string {
  return protocols.map((p) => p.toUpperCase()).join(" / ");
}

const CORRUPT_CONFIG_CODES = new Set([
  "proxy_invalid_config",
  "proxy_invalid_host",
  "proxy_auth_unsupported",
  "proxy_invalid_port",
  "proxy_invalid_bypass",
  "proxy_read_failed",
]);

const IPC_ERROR_MESSAGES: Record<string, string> = {
  proxy_auth_unsupported: "首版暂不支持带账号密码认证的代理，请改用无鉴权代理地址。",
  proxy_invalid_config: "本地代理配置文件格式无效或已损坏，可点击「恢复默认（跟随系统）」修复。",
  proxy_invalid_host: "代理主机格式无效，请填写域名、标准 IPv4 或 [IPv6] 地址。",
  proxy_invalid_port: "代理端口无效，请填写 1 到 65535 之间的整数。",
  proxy_invalid_bypass: "绕过规则包含无效项，请检查域名、后缀或 IP 格式。",
  proxy_invalid_target: "不支持的探测目标。",
  proxy_read_failed: "无法读取本地代理配置文件，可尝试重置恢复。",
  proxy_write_failed: "无法写入本地代理配置文件，请检查磁盘权限。",
  proxy_client_unavailable: "桌面端代理客户端初始化失败，请检查配置后重试。",
  proxy_scope_unavailable: "当前运行目录不支持托管代理配置。",
  proxy_busy: "另一项代理操作正在执行，请稍后重试。",
  proxy_version_overflow: "代理配置版本达到上限，无法继续保存。",
  proxy_gateway_busy: "受管内核正忙于其他启停或更新任务，请稍后重试。",
  proxy_gateway_unverified: "无法核验受管内核运行状态或新实例健康检查未通过，可在「内核管理」页检查。",
  proxy_gateway_preflight_failed: "受管内核启动预检未通过，未执行重启。",
  proxy_gateway_drain_failed: "排空并停止旧受管内核失败，请稍后重试。",
  proxy_gateway_restart_failed: "受管内核未能按新代理配置启动。",
  proxy_gateway_rolled_back: "新配置下受管内核未通过健康校验，已自动回退到上一份可用配置并恢复运行。",
  proxy_gateway_recovery_failed: "新配置下受管内核启动失败，且自动回退恢复未成功，请尝试「恢复默认（跟随系统）」或在「内核管理」页手动启动。",
};

export function extractProxyIpcCode(error: unknown): string | null {
  const raw =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : typeof error === "object" && error !== null && "message" in error
          ? String((error as { message?: unknown }).message ?? "")
          : "";
  const match = raw.match(/\bproxy_[a-z0-9_]+\b/);
  return match ? match[0] : null;
}

export function isCorruptProxyConfigError(error: unknown): boolean {
  const code = extractProxyIpcCode(error);
  return code !== null && CORRUPT_CONFIG_CODES.has(code);
}

export function describeProxyIpcError(error: unknown, fallback = "操作未完成，请稍后重试。"): string {
  const code = extractProxyIpcCode(error);
  if (code && IPC_ERROR_MESSAGES[code]) {
    return IPC_ERROR_MESSAGES[code]!;
  }
  return fallback;
}
