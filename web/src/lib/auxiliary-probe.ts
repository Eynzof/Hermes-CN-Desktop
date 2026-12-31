import type { ProviderProbeResult } from "@hermes/protocol";
import { extractErrorCarriers, formatOperationError } from "@/lib/error-normalizer";
import { localNetworkPermissionHint } from "@/lib/local-network-hint";
import {
  configuredProviderBaseUrl,
  desktopRuntimeProvider,
  detectCustomApiModeFromUrl,
  getProviderEntry,
  type ProviderPreset,
} from "@/lib/provider-catalog";
import { redactProbeSecret } from "@/lib/provider-probe";
import { wireProfile } from "@/lib/session-profile";
import { getAuxiliarySlot, normalizeRouteBaseUrl } from "@/lib/auxiliary-config";
import type { AuxiliaryTaskDefinition, AuxiliaryTaskForm } from "@/routes/settings-models-constants";

export interface AuxiliaryMainModelFallback {
  provider?: string | null;
  model?: string | null;
  baseUrl?: string | null;
}

export interface AuxiliaryProbeRequestParams {
  provider: string;
  api_key?: string;
  base_url?: string;
  api_mode?: string;
  profile?: string;
  timeout_ms?: number;
}

export type AuxiliaryProbeTarget =
  | {
      kind: "ready";
      isAutoFallback: boolean;
      hasInlineKey: boolean;
      isNeutralPlaceholder: boolean;
      providerId: string;
      providerLabel: string;
      targetModel: string;
      targetBaseUrl: string;
      params: AuxiliaryProbeRequestParams;
    }
  | { kind: "invalid"; message: string }
  | { kind: "auto_unavailable"; message: string };

export interface AuxiliaryProbeFeedback {
  tone: "ok" | "warn" | "err";
  title: string;
  metrics?: string;
  detail: string;
  targetUrl?: string;
  extraHint?: string;
}

export const AUXILIARY_LAN_UNREACHABLE_MESSAGE =
  "无法连上局域网/本机服务，请确认目标设备已开机、监听地址与端口正确（已自动绕过代理直连）。";
const AUTO_UNAVAILABLE_MESSAGE = "当前自动跟随主模型，切到指定服务商后可单独测连通。";
const LOCAL_DOMAIN_SUFFIXES = [
  ".localhost",
  ".local",
  ".docker.internal",
  ".containers.internal",
  ".lima.internal",
];
export const AUXILIARY_LAN_ERROR_PATTERN =
  /timeout|timed out|refused|econnrefused|unreachable|no route|connect(?:ion)?\s*(?:refused|reset|failed|error)|failed to fetch|ehostunreach|enetunreach/i;
const SENSITIVE_QUERY_PARAM_RE = /(?:key|token|secret|auth|pass|cred)/i;

function asRecord(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, any>)
    : {};
}

export function validateAuxiliaryBaseUrl(
  raw: string,
): { ok: true; url: string } | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, url: "" };
  if (/[\s\u0000-\u001f]/.test(trimmed)) {
    return { ok: false, message: "自定义接口地址不能包含空格或控制字符。" };
  }
  if (!/^https?:\/\//i.test(trimmed)) {
    return {
      ok: false,
      message: "自定义接口地址必须以 http:// 或 https:// 开头，例如 http://127.0.0.1:11434/v1。",
    };
  }
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) {
      return { ok: false, message: "自定义接口地址格式无效，请检查协议、主机名与端口。" };
    }
    if (parsed.username || parsed.password) {
      return {
        ok: false,
        message: "自定义接口地址不能包含账号或密码凭据，请改用下方独立 API Key。",
      };
    }
    return { ok: true, url: trimmed };
  } catch {
    return { ok: false, message: "自定义接口地址格式无效，请检查协议、主机名与端口。" };
  }
}

function isLocalIpv4Octets(a: number, b: number, c: number, d: number): boolean {
  return (
    a === 127 ||
    (a === 0 && b === 0 && c === 0 && d === 0) ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

function parseMappedIpv4(bare: string): [number, number, number, number] | null {
  const dotted = /^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(bare);
  if (dotted) {
    const nums = dotted.slice(1).map(Number);
    return nums.every((n) => n <= 255) ? (nums as [number, number, number, number]) : null;
  }
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(bare);
  if (!hex) return null;
  const hi = Number.parseInt(hex[1]!, 16);
  const lo = Number.parseInt(hex[2]!, 16);
  return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
}

/** Match Desktop Rust `local_host` & Core `is_local_model_host` (RFC 1918, loopback, Tailscale CGNAT, mDNS, container hosts). */
export function isPrivateOrLocalBaseUrl(baseUrl: string | undefined | null): boolean {
  const trimmed = (baseUrl ?? "").trim();
  if (!trimmed) return false;
  let bare: string;
  try {
    bare = new URL(trimmed).hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
  } catch {
    return false;
  }
  if (!bare) return false;
  if (
    bare === "localhost" ||
    LOCAL_DOMAIN_SUFFIXES.some((suffix) => bare.endsWith(suffix)) ||
    (!bare.includes(".") && !bare.includes(":"))
  ) {
    return true;
  }
  if (bare.includes(":")) {
    if (
      bare === "::1" ||
      bare === "::" ||
      /^f[cd][0-9a-f]{2}:/.test(bare) ||
      /^fe[89ab][0-9a-f]:/.test(bare)
    ) {
      return true;
    }
    const mapped = parseMappedIpv4(bare);
    return mapped ? isLocalIpv4Octets(...mapped) : false;
  }
  const parts = bare.split(".");
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p))) return false;
  const [a, b, c, d] = parts.map(Number);
  return a <= 255 && b <= 255 && c <= 255 && d <= 255 && isLocalIpv4Octets(a, b, c, d);
}

/** Strip userinfo, query parameters, and fragments before displaying any probed URL in UI. */
export function sanitizeDisplayBaseUrl(baseUrl: string): string {
  try {
    const parsed = new URL(baseUrl);
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return "";
  }
}

export function extractUrlSecrets(baseUrl: string | undefined | null): string[] {
  const trimmed = (baseUrl ?? "").trim();
  if (!trimmed) return [];
  const secrets = new Set<string>();
  try {
    const parsed = new URL(trimmed);
    if (parsed.username) secrets.add(parsed.username);
    if (parsed.password) secrets.add(parsed.password);
    for (const [k, v] of parsed.searchParams.entries()) {
      const value = v.trim();
      if (value && (SENSITIVE_QUERY_PARAM_RE.test(k) || value.length >= 8)) {
        secrets.add(value);
      }
    }
  } catch {
    // Ignore malformed URLs.
  }
  return Array.from(secrets);
}

function findProviderPreset(
  allProviders: readonly ProviderPreset[],
  rawProvider: string,
): ProviderPreset | undefined {
  const direct = allProviders.find((p) => p.id === rawProvider);
  if (direct) return direct;
  if (rawProvider.startsWith("custom:")) {
    const stripped = rawProvider.slice("custom:".length);
    return allProviders.find(
      (p) => p.id === stripped || desktopRuntimeProvider(p.id) === rawProvider,
    );
  }
  return allProviders.find((p) => p.id === `custom:${rawProvider}`);
}

function resolveMainModelRoute(
  config: Record<string, any> | undefined,
  def: AuxiliaryTaskDefinition,
  fallback?: AuxiliaryMainModelFallback,
) {
  const modelObj = asRecord(config?.model);
  const existingSlot = getAuxiliarySlot(config, def.id);
  const savedSlotProvider =
    typeof existingSlot.provider === "string" ? existingSlot.provider.trim().toLowerCase() : "";
  const savedSlotIsAuto = !savedSlotProvider || savedSlotProvider === "auto";

  const candidates = [
    {
      provider: modelObj.provider,
      model: modelObj.default ?? modelObj.model,
      baseUrl: modelObj.base_url,
      apiMode: modelObj.api_mode,
    },
    {
      provider: config?.provider,
      model: typeof config?.model === "string" ? config.model : "",
      baseUrl: config?.base_url,
      apiMode: "",
    },
    {
      provider: fallback?.provider,
      model: fallback?.model,
      baseUrl: fallback?.baseUrl,
      apiMode: "",
    },
    ...(savedSlotIsAuto
      ? [
          {
            provider: def.effective?.provider,
            model: def.effective?.model,
            baseUrl: def.effective?.base_url,
            apiMode: "",
          },
        ]
      : []),
  ];

  for (const item of candidates) {
    const provider = typeof item.provider === "string" ? item.provider.trim() : "";
    if (provider && provider !== "auto") {
      return {
        provider,
        model: typeof item.model === "string" ? item.model.trim() : "",
        baseUrl: typeof item.baseUrl === "string" ? item.baseUrl.trim() : "",
        apiMode: typeof item.apiMode === "string" ? item.apiMode.trim() : "",
      };
    }
  }
  return { provider: "", model: "", baseUrl: "", apiMode: "" };
}

export function resolveAuxiliaryProbeTarget(input: {
  config: Record<string, any> | undefined;
  form: AuxiliaryTaskForm;
  def: AuxiliaryTaskDefinition;
  allProviders: readonly ProviderPreset[];
  profile: string;
  mainModelFallback?: AuxiliaryMainModelFallback;
}): AuxiliaryProbeTarget {
  const { config, form, def, allProviders, profile, mainModelFallback } = input;
  const isAuto = !form.provider.trim() || form.provider.trim() === "auto";
  const main = isAuto ? resolveMainModelRoute(config, def, mainModelFallback) : null;
  if (isAuto && !main?.provider) return { kind: "auto_unavailable", message: AUTO_UNAVAILABLE_MESSAGE };

  const rawProvider = isAuto ? main!.provider : form.provider.trim();
  const preset = findProviderPreset(allProviders, rawProvider);
  const providerId = preset?.id ?? rawProvider;
  const primaryEntry = getProviderEntry(config, providerId);
  const entry =
    Object.keys(primaryEntry).length > 0
      ? primaryEntry
      : rawProvider !== providerId
        ? getProviderEntry(config, rawProvider)
        : primaryEntry;

  const draftCheck = isAuto ? { ok: true as const, url: main!.baseUrl } : validateAuxiliaryBaseUrl(form.baseUrl);
  if (!draftCheck.ok) return { kind: "invalid", message: draftCheck.message };

  const originalBaseUrl = configuredProviderBaseUrl(entry) || preset?.baseUrl?.trim() || "";
  const resolvedBaseUrl = draftCheck.url || originalBaseUrl;
  const urlCheck = validateAuxiliaryBaseUrl(resolvedBaseUrl);
  if (!urlCheck.ok) {
    return isAuto
      ? { kind: "auto_unavailable", message: AUTO_UNAVAILABLE_MESSAGE }
      : { kind: "invalid", message: urlCheck.message };
  }
  if (providerId.startsWith("custom:") && !urlCheck.url) {
    return isAuto
      ? { kind: "auto_unavailable", message: AUTO_UNAVAILABLE_MESSAGE }
      : {
          kind: "invalid",
          message: "未找到该服务商的接口地址，请在高级设置中填写以 http:// 或 https:// 开头的地址。",
        };
  }

  const inlineKey = isAuto ? "" : form.apiKey.trim();
  // Mirror settings-models-section.tsx cross-host credential guard (H325 P0-1):
  // never send a built-in provider slug when the probed endpoint deviates from the
  // provider's saved/preset base_url, or Core would attach the main provider key to
  // an unrelated or plaintext host.
  const usingSavedProviderEndpoint =
    !urlCheck.url ||
    (Boolean(originalBaseUrl) &&
      normalizeRouteBaseUrl(urlCheck.url) === normalizeRouteBaseUrl(originalBaseUrl));

  if (!usingSavedProviderEndpoint && !inlineKey && !isPrivateOrLocalBaseUrl(urlCheck.url)) {
    return {
      kind: "invalid",
      message: isAuto
        ? "当前主模型使用了自定义接口地址，不会自动发送默认服务商密钥；请切到指定服务商并填写独立 API Key 后再测连通。"
        : "修改自定义接口地址后请先填写新的独立 API Key，不会向第三方地址发送原服务商密钥。",
    };
  }

  const wireProvider = usingSavedProviderEndpoint
    ? desktopRuntimeProvider(providerId)
    : "custom-draft";

  const explicitMode = isAuto ? main!.apiMode : def.supportsApiMode ? (form.apiMode ?? "").trim() : "";
  const detectedMode =
    draftCheck.url && detectCustomApiModeFromUrl(draftCheck.url) === "anthropic_messages"
      ? "anthropic_messages"
      : "";
  const apiMode =
    explicitMode ||
    detectedMode ||
    preset?.apiMode ||
    (typeof entry.api_mode === "string" ? entry.api_mode.trim() : "");
  const routedProfile = wireProfile(profile);

  return {
    kind: "ready",
    isAutoFallback: isAuto,
    hasInlineKey: Boolean(inlineKey),
    isNeutralPlaceholder: wireProvider === "custom-draft",
    providerId,
    providerLabel: preset?.name || providerId,
    targetModel: isAuto ? main!.model : form.model.trim(),
    targetBaseUrl: urlCheck.url,
    params: {
      provider: wireProvider,
      ...(urlCheck.url ? { base_url: urlCheck.url } : {}),
      ...(inlineKey ? { api_key: inlineKey } : {}),
      ...(apiMode ? { api_mode: apiMode } : {}),
      ...(routedProfile ? { profile: routedProfile } : {}),
      timeout_ms: 8000,
    },
  };
}

export function formatAuxiliaryProbeFeedback(
  result: ProviderProbeResult,
  target: Extract<AuxiliaryProbeTarget, { kind: "ready" }>,
): AuxiliaryProbeFeedback {
  const targetUrl = target.targetBaseUrl ? sanitizeDisplayBaseUrl(target.targetBaseUrl) || undefined : undefined;
  const latency = Math.max(0, Math.round(result.latency_ms ?? 0));
  if (result.ok) {
    const count = typeof result.model_count === "number" ? result.model_count : 0;
    const metrics = count > 0 ? `${latency} ms · 可用模型 ${count} 个` : `${latency} ms`;
    const hasFullModelsArray = Array.isArray((result as { models?: unknown }).models);
    const rawModels = hasFullModelsArray
      ? ((result as { models?: unknown[] }).models ?? [])
      : (result.sample_models ?? []);
    const listed = rawModels
      .filter((m): m is string => typeof m === "string")
      .map((m) => m.trim())
      .filter(Boolean);
    const isCompleteList = hasFullModelsArray || (count > 0 && listed.length >= count);

    if (target.targetModel && listed.length > 0) {
      if (listed.includes(target.targetModel)) {
        return {
          tone: "ok",
          title: target.isAutoFallback ? "主模型连接成功 · 模型可用" : "连接成功 · 模型可用",
          metrics,
          detail: target.isAutoFallback
            ? `已测试当前主模型（${target.providerLabel} · ${target.targetModel}），接口连通且模型可用。`
            : `目标模型 ${target.targetModel} 可用。`,
          targetUrl,
        };
      }
      if (isCompleteList) {
        return {
          tone: "warn",
          title: target.isAutoFallback ? "主模型接口可连通" : "接口可连通",
          metrics,
          detail: `接口可连通，但返回列表中未找到 ${target.targetModel}，请核对模型 ID（部分中转站不列出全部模型）。`,
          targetUrl,
        };
      }
    }
    return {
      tone: "ok",
      title: target.isAutoFallback ? "主模型连接成功" : "连接成功",
      metrics,
      detail: target.isAutoFallback
        ? `已测试当前主模型（${target.providerLabel}${target.targetModel ? ` · ${target.targetModel}` : ""}），接口测试已通过。`
        : "接口可正常连通。",
      targetUrl,
    };
  }

  const rawError = (result.error ?? "").trim();
  const kind = result.error_kind as string | null;
  const status = result.status_code ?? null;
  const metrics = latency > 0 ? `${latency} ms` : undefined;
  const err = (title: string, detail: string, extraHint?: string): AuxiliaryProbeFeedback => ({
    tone: "err",
    title,
    metrics,
    detail,
    extraHint,
    targetUrl,
  });

  if (
    isPrivateOrLocalBaseUrl(target.targetBaseUrl) &&
    (kind === "timeout" || kind === "network" || AUXILIARY_LAN_ERROR_PATTERN.test(rawError))
  ) {
    return err(
      kind === "timeout" ? "局域网/本机连接超时" : "无法连上局域网/本机服务",
      AUXILIARY_LAN_UNREACHABLE_MESSAGE,
      localNetworkPermissionHint(rawError, target.targetBaseUrl) ?? undefined,
    );
  }
  if (kind === "auth" || status === 401 || status === 403) {
    if (!target.hasInlineKey && (target.providerId.startsWith("custom:") || target.isNeutralPlaceholder)) {
      return err(
        "鉴权失败",
        `自定义服务商的已存密钥不会在辅助探测中自动带出${status ? `（状态码 ${status}）` : ""}，请在下方「独立 API Key」中填入密钥后重试。`,
      );
    }
    return err(
      "鉴权失败",
      `API Key 无效、未配置或无访问权限${status ? `（状态码 ${status}）` : ""}，请检查服务商密钥或下方独立 API Key。`,
    );
  }
  if (kind === "protocol" || status === 404 || status === 405 || /protocol|wrong version/i.test(rawError)) {
    return err(
      "接口地址或协议不匹配",
      `目标服务未按预期协议响应${status ? `（状态码 ${status}）` : ""}，请核对自定义接口地址与接口协议设置。`,
    );
  }
  if (status === 429) {
    return err("请求受限或额度不足", "目标服务返回限流或额度不足（状态码 429），请稍后重试或检查账户额度。");
  }
  if (kind === "timeout") {
    return err("连接超时", "目标服务在超时时间内未响应，请检查网络连接、代理设置或服务商状态后重试。");
  }
  if (kind === "network") {
    return err("无法连接目标服务", "连接被拒绝或目标地址不可达，请检查接口地址、端口与网络代理设置。");
  }
  return err(
    status != null ? "服务返回异常响应" : "测试连接失败",
    status != null
      ? `目标服务返回异常状态（状态码 ${status}），请检查接口地址、接口协议或稍后重试。`
      : "未能完成连通校验，请检查服务商、接口地址与密钥配置后重试。",
  );
}

export function formatAuxiliaryProbeException(
  error: unknown,
  target: Extract<AuxiliaryProbeTarget, { kind: "ready" }>,
  submittedSecret?: string,
): AuxiliaryProbeFeedback {
  const targetUrl = target.targetBaseUrl ? sanitizeDisplayBaseUrl(target.targetBaseUrl) || undefined : undefined;
  const secrets = [
    ...(submittedSecret?.trim() ? [submittedSecret.trim()] : []),
    ...extractUrlSecrets(target.targetBaseUrl),
  ];
  const raw = redactProbeSecret(extractErrorCarriers(error).rawMessage, secrets);
  if (isPrivateOrLocalBaseUrl(target.targetBaseUrl) && AUXILIARY_LAN_ERROR_PATTERN.test(raw)) {
    return {
      tone: "err",
      title: "无法连上局域网/本机服务",
      detail: AUXILIARY_LAN_UNREACHABLE_MESSAGE,
      extraHint: localNetworkPermissionHint(raw, target.targetBaseUrl) ?? undefined,
      targetUrl,
    };
  }
  return {
    tone: "err",
    title: "测试连接失败",
    detail: redactProbeSecret(formatOperationError(error, "测试连接", "connection"), secrets),
    targetUrl,
  };
}
