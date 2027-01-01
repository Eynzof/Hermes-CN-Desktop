import type { ProviderProbeResult } from "@hermes/protocol";
import type { ProviderApiMode } from "./provider-catalog";
import { fetchExternalJSON } from "./transport";
import { recordFeatureUsed } from "./telemetry-features";

export type ProbeErrorKind = NonNullable<ProviderProbeResult["error_kind"]>;
export type ProbeProtocol = ProviderApiMode | "gemini";

export const COMMANDCODE_SESSION_HEADER = "CommandCode-Session-Id";

const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const HEADER_VALUE_RE = /^[\t\x20-\x7e\x80-\xff]+$/;
const SENSITIVE_HEADER_NAME_RE = /(?:auth|token|secret|key|pass|cred|cookie|signature|jwt)/i;
const EPHEMERAL_PROBE_SESSION_RE = /^hermes-probe-[a-f0-9-]+$/i;
const FORBIDDEN_EXTRA_HEADERS = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "content-type",
  "accept",
]);
const FORBIDDEN_AFFINITY_HEADERS = new Set([
  ...FORBIDDEN_EXTRA_HEADERS,
  "authorization",
  "x-api-key",
  "x-goog-api-key",
  "anthropic-version",
]);

export function isCommandCodeBaseUrl(baseUrl?: string | null): boolean {
  const trimmed = (baseUrl ?? "").trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
    if (!host || host.startsWith(".") || host.includes("..")) return false;
    return host === "commandcode.ai" || host.endsWith(".commandcode.ai");
  } catch {
    return false;
  }
}

export function probeAuthHeaders(
  protocol: ProbeProtocol,
  key: string,
  baseUrl?: string,
): Record<string, string> {
  if (protocol === "anthropic_messages") {
    if (isCommandCodeBaseUrl(baseUrl)) {
      return { "anthropic-version": "2023-06-01", ...(key && { Authorization: `Bearer ${key}` }) };
    }
    return { "anthropic-version": "2023-06-01", ...(key && { "x-api-key": key }) };
  }
  if (!key) return {};
  return protocol === "gemini" ? { "x-goog-api-key": key } : { Authorization: `Bearer ${key}` };
}

function createProbeSessionId(): string {
  const cryptoObj = globalThis.crypto;
  if (typeof cryptoObj?.randomUUID === "function") {
    return `hermes-probe-${cryptoObj.randomUUID().replace(/-/g, "")}`;
  }
  if (typeof cryptoObj?.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    cryptoObj.getRandomValues(bytes);
    return `hermes-probe-${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
  }
  return `hermes-probe-${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 14)}`;
}

function sanitizeExtraHeaders(raw?: Record<string, unknown> | null): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: Record<string, string> = {};
  const seenLower = new Map<string, string>();
  for (const [rawKey, rawValue] of Object.entries(raw)) {
    const key = rawKey.trim();
    if (!key || !HEADER_NAME_RE.test(key)) continue;
    if (rawValue == null) continue;
    if (typeof rawValue !== "string" && typeof rawValue !== "number" && typeof rawValue !== "boolean") continue;
    const value = String(rawValue).trim();
    if (!value || !HEADER_VALUE_RE.test(value)) continue;
    const lower = key.toLowerCase();
    const prev = seenLower.get(lower);
    if (prev) delete result[prev];
    result[key] = value;
    seenLower.set(lower, key);
  }
  return result;
}

export function hasConfiguredExtraHeaders(entry: Record<string, unknown> | undefined): boolean {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
  return Object.keys(sanitizeExtraHeaders(entry.extra_headers as Record<string, unknown> | undefined)).length > 0;
}

export function resolveProviderProbeExtraHeaders(
  entry: Record<string, unknown> | undefined,
  options?: { expectedBaseUrl?: string; createSessionId?: () => string },
): Record<string, string> | undefined {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return undefined;
  if (options?.expectedBaseUrl !== undefined) {
    const savedUrl = String(entry.base_url ?? entry.url ?? entry.api ?? "").trim().replace(/\/+$/, "");
    const targetUrl = options.expectedBaseUrl.trim().replace(/\/+$/, "");
    if (savedUrl && savedUrl !== targetUrl) return undefined;
  }
  const headers = sanitizeExtraHeaders(entry.extra_headers as Record<string, unknown> | undefined);
  if (typeof entry.session_affinity_header === "string") {
    const affinityName = entry.session_affinity_header.trim();
    const lowerAffinity = affinityName.toLowerCase();
    if (
      affinityName &&
      HEADER_NAME_RE.test(affinityName) &&
      !FORBIDDEN_AFFINITY_HEADERS.has(lowerAffinity) &&
      !Object.keys(headers).some((k) => k.toLowerCase() === lowerAffinity)
    ) {
      headers[affinityName] = (options?.createSessionId ?? createProbeSessionId)();
    }
  }
  return Object.keys(headers).length > 0 ? headers : undefined;
}

export function collectProbeSecrets(
  apiKey?: string | null,
  extraHeaders?: Record<string, string> | null,
): string[] {
  const secrets = new Set<string>();
  const trimmedKey = (apiKey ?? "").trim();
  if (trimmedKey) secrets.add(trimmedKey);
  const cleaned = sanitizeExtraHeaders(extraHeaders);
  for (const [key, value] of Object.entries(cleaned)) {
    if (EPHEMERAL_PROBE_SESSION_RE.test(value)) continue;
    if (SENSITIVE_HEADER_NAME_RE.test(key)) {
      if (value.length >= 4 && !/^\d{3}$/.test(value)) secrets.add(value);
      const scheme = /^(?:bearer|basic|token|apikey)\s+(.+)$/i.exec(value);
      const inner = scheme?.[1]?.trim() ?? "";
      if (inner.length >= 4 && !/^\d{3}$/.test(inner)) secrets.add(inner);
    } else if (value.length >= 6 && !/^(?:http\s+\d{3}|\d{3})$/i.test(value)) {
      secrets.add(value);
    }
  }
  return Array.from(secrets).sort((a, b) => b.length - a.length);
}

export function buildChatCompletionsUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
}

export function buildResponsesUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/responses`;
}

/**
 * Anthropic Messages 端点。镜像 Anthropic SDK 的拼接规则（SDK 自动追加
 * /v1/messages，所以 Claude Code 中转的 baseUrl 通常不带 /v1）；已带 /v1
 * 的 base 只补 /messages，避免拼出 /v1/v1。
 */
export function anthropicApiBase(baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  return base.endsWith("/v1") ? base : `${base}/v1`;
}

export function buildAnthropicMessagesUrl(baseUrl: string): string {
  return `${anthropicApiBase(baseUrl)}/messages`;
}

export function buildGeminiGenerateContentUrl(baseUrl: string, model: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  return `${base}/models/${encodeURIComponent(model)}:generateContent`;
}

export function statusCodeFromErrorMessage(message: string): number | null {
  const match = message.match(/\bHTTP\s+(\d{3})\b/i);
  return match ? Number(match[1]) : null;
}

export function probeErrorKind(statusCode: number | null, message: string): ProbeErrorKind {
  const lower = message.toLowerCase();
  if (statusCode === 401 || statusCode === 403 || /unauthor|api key|token|credential/.test(lower)) {
    return "auth";
  }
  if (/timeout|timed out/.test(lower)) return "timeout";
  if (statusCode != null) return "http";
  if (/network|failed to fetch|cors|connection/.test(lower)) return "network";
  return "unknown";
}

export function redactProbeSecret(
  text: string,
  secret?: string | readonly string[] | null,
): string {
  if (!text || !secret) return text;
  const secrets = typeof secret === "string" ? [secret] : secret;
  let redacted = text;
  for (const raw of secrets) {
    const trimmed = (raw ?? "").trim();
    if (!trimmed) continue;
    redacted = redacted.split(trimmed).join("[REDACTED]");
    const encoded = encodeURIComponent(trimmed);
    if (encoded !== trimmed) {
      redacted = redacted.split(encoded).join("[REDACTED]");
    }
  }
  return redacted;
}

export function sanitizeProbeResult(
  result: ProviderProbeResult,
  secret?: string | readonly string[] | null,
): ProviderProbeResult {
  if (!result.error) return result;
  const sanitized = redactProbeSecret(result.error, secret);
  return sanitized === result.error ? result : { ...result, error: sanitized };
}

export interface DirectProbeInput {
  apiKey: string;
  baseUrl: string;
  model: string;
  extraHeaders?: Record<string, string>;
}

async function probeWithMinimalRequest(
  input: DirectProbeInput,
  buildUrl: (baseUrl: string) => string,
  protocol: ProbeProtocol,
  buildBody: (model: string) => Record<string, unknown>,
): Promise<ProviderProbeResult> {
  const apiKey = input.apiKey.trim();
  const baseUrl = input.baseUrl.trim();
  const model = input.model.trim();
  if (!baseUrl || !model) {
    return {
      ok: false,
      latency_ms: 0,
      model_count: 0,
      sample_models: [],
      status_code: null,
      error: !baseUrl ? "base_url is required" : "model is required",
      error_kind: "unknown",
    };
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Accept": "application/json",
    ...probeAuthHeaders(protocol, apiKey, baseUrl),
  };
  const protectedLower = new Set(FORBIDDEN_EXTRA_HEADERS);
  for (const existingKey of Object.keys(headers)) {
    protectedLower.add(existingKey.toLowerCase());
  }
  const acceptedExtraHeaders: Record<string, string> = {};
  for (const [key, value] of Object.entries(sanitizeExtraHeaders(input.extraHeaders))) {
    if (protectedLower.has(key.toLowerCase())) continue;
    headers[key] = value;
    acceptedExtraHeaders[key] = value;
  }
  if (
    isCommandCodeBaseUrl(baseUrl) &&
    !Object.keys(headers).some((k) => k.toLowerCase() === COMMANDCODE_SESSION_HEADER.toLowerCase())
  ) {
    headers[COMMANDCODE_SESSION_HEADER] = createProbeSessionId();
  }
  const redactSecrets = collectProbeSecrets(apiKey, acceptedExtraHeaders);

  const start = performance.now();
  recordFeatureUsed("model_speed_test");
  try {
    await fetchExternalJSON<unknown>(buildUrl(baseUrl), {
      allowModelEndpoint: true,
      method: "POST",
      headers,
      body: JSON.stringify(buildBody(model)),
      redactSecrets: redactSecrets.length > 0 ? redactSecrets : undefined,
    });
    return {
      ok: true,
      latency_ms: Math.max(0, Math.round(performance.now() - start)),
      model_count: 1,
      sample_models: [model],
      status_code: 200,
      error: null,
      error_kind: null,
    };
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    const message = redactProbeSecret(rawMessage, redactSecrets);
    const statusCode = statusCodeFromErrorMessage(message);
    return {
      ok: false,
      latency_ms: Math.max(0, Math.round(performance.now() - start)),
      model_count: 0,
      sample_models: [],
      status_code: statusCode,
      error: message,
      error_kind: probeErrorKind(statusCode, message),
    };
  }
}

/**
 * 对不提供 /models 端点的 OpenAI 兼容服务商发一次极小的 chat/completions
 * 请求，真实验证 API Key + Base URL + 模型三元组。
 */
export function probeChatCompletionsProvider(input: DirectProbeInput): Promise<ProviderProbeResult> {
  return probeWithMinimalRequest(
    input,
    buildChatCompletionsUrl,
    "chat_completions",
    (model) => ({
      model,
      messages: [{ role: "user", content: "ping" }],
      max_tokens: 1,
      stream: false,
    }),
  );
}

/** Google AI Studio 原生 Gemini REST 探测；与 Core 的 GeminiNativeClient 使用同一端点。 */
export function probeGeminiProvider(input: DirectProbeInput): Promise<ProviderProbeResult> {
  return probeWithMinimalRequest(
    input,
    (baseUrl) => buildGeminiGenerateContentUrl(baseUrl, input.model.trim()),
    "gemini",
    () => ({
      contents: [{ role: "user", parts: [{ text: "ping" }] }],
      generationConfig: { maxOutputTokens: 1 },
    }),
  );
}

/**
 * Anthropic 格式（Claude Code 中转）的对称探测：POST /v1/messages +
 * x-api-key 鉴权。这类中转大多不提供 /models 端点，且严格网关会拒绝
 * Bearer-only 请求，走 OpenAI 风格探测会把有效密钥误报成鉴权失败。
 */
export function probeAnthropicMessagesProvider(input: DirectProbeInput): Promise<ProviderProbeResult> {
  return probeWithMinimalRequest(
    input,
    buildAnthropicMessagesUrl,
    "anthropic_messages",
    (model) => ({
      model,
      max_tokens: 1,
      messages: [{ role: "user", content: "ping" }],
    }),
  );
}

/**
 * OpenAI Responses API（`codex_responses`）最小连通探测：POST /responses + Bearer 鉴权。
 */
export function probeResponsesProvider(input: DirectProbeInput): Promise<ProviderProbeResult> {
  return probeWithMinimalRequest(
    input,
    buildResponsesUrl,
    "codex_responses",
    (model) => ({
      model,
      input: "ping",
      max_output_tokens: 16,
      stream: false,
      store: false,
    }),
  );
}
