import type { ProviderApiMode } from "./provider-catalog";
import {
  anthropicApiBase, buildAnthropicMessagesUrl, buildChatCompletionsUrl, buildGeminiGenerateContentUrl,
  probeAuthHeaders, type ProbeProtocol,
} from "./provider-probe";
import { runtime } from "./runtime";
import { fetchExternalProbe } from "./transport";

export interface ModelDiagnosticInput {
  providerId: string;
  apiMode: ProviderApiMode;
  model: string;
  baseUrl: string;
  apiKey: string;
  supportsModelListing?: boolean;
}

export const DIAGNOSTIC_STAGES = ["models", "chat", "tools"] as const;
type Stage = typeof DIAGNOSTIC_STAGES[number];
type Kind =
  | "ok" | "listUnavailable" | "invalidUrl" | "missingModel" | "credential"
  | "network" | "timeout" | "auth" | "policy" | "quota" | "rateLimit" | "http"
  | "html" | "nonJson" | "notList" | "empty" | "reasoningOnly" | "protocol"
  | "toolsUnsupported" | "toolChoice" | "toolsIgnored" | "toolText" | "toolInvalid";

// No provider messages, URLs, response excerpts or arbitrary metadata cross this boundary.
export interface DiagnosticResult {
  stage: Stage;
  kind: Kind;
  status?: number;
  requestId?: string;
}

interface Options {
  signal?: AbortSignal;
  isCurrent?: () => boolean;
  onResult?: (result: DiagnosticResult) => void;
}

type JsonObject = Record<string, unknown>;
const isObject = (v: unknown): v is JsonObject => !!v && typeof v === "object" && !Array.isArray(v);
const object = (v: unknown): JsonObject => isObject(v) ? v : {};
const items = (v: unknown): JsonObject[] => Array.isArray(v) ? v.map(object) : [];
const text = (v: unknown): string => typeof v === "string" ? v.trim() : "";

function parseJson(raw: string): unknown {
  try { return JSON.parse(raw); } catch { return undefined; }
}

function parseModelUrl(value: string, apiKey?: string): URL | null {
  try {
    const url = new URL(value);
    if (!/^https?:\/\/[^/]/i.test(value) || /[?#\\\s]/.test(value) || url.username || url.password) return null;
    // Split before decoding so an escaped slash inside a key stays in its segment.
    const segments = url.pathname.split("/").map(decodeURIComponent);
    const path = segments.join("/");
    if (/(?:^|\/)(?:sk[-_]|AIza|gh[pousr]_|github_pat_|AKIA|eyJ)[\w-]{12,}/i.test(path)) return null;
    if (apiKey && (segments.includes(apiKey) || path.split("/").includes(apiKey)
      || (apiKey.length >= 8 && (value.includes(apiKey) || path.includes(apiKey))))) return null;
    return url;
  } catch {
    return null;
  }
}

export function isCleanModelUrl(value: string): boolean {
  return parseModelUrl(value) !== null;
}

function diagnosticProtocol(input: ModelDiagnosticInput): ProbeProtocol | null {
  const { baseUrl, apiMode, providerId, apiKey } = input;
  const url = parseModelUrl(baseUrl, apiKey);
  if (!url) return null;
  const { hostname, protocol, pathname } = url;
  // Browser-only diagnostics have no native model URL validation.
  const local = /^(?:(?:.*\.)?localhost\.?|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\]|\[::\])$/.test(hostname);
  if (protocol === "http:" && !local && !window.hermesDesktop?.externalRequest) return null;
  if (apiMode === "chat_completions" && (providerId === "gemini" ||
    (hostname === "generativelanguage.googleapis.com" && !pathname.endsWith("/openai")))) return "gemini";
  return apiMode;
}

const ID_HEADERS = [
  "x-request-id", "request-id", "anthropic-request-id", "x-amzn-requestid",
  "x-amzn-request-id", "x-goog-request-id", "x-ms-request-id", "cf-ray",
];

function safeRequestId(value: unknown, secrets: unknown[]): value is string {
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9_-]{3,127}$/i.test(value)) return false;
  // Reject prose, credentials and their common prefixes even on trusted-looking header names.
  if (!/\d|^(?:req(?:uest)?[_-]|[a-f]{16,}$)/i.test(value) ||
    /(?:sk[-_]|AIza|bearer|token|secret|session|password|api[-_]?key|gh[pousr]_|github_pat_|AKIA|eyJ)/i.test(value)) return false;
  const id = value.toLowerCase();
  const compactId = id.replace(/[-_]/g, "");
  return !secrets.some(raw => {
    const secret = text(raw).toLowerCase().replace(/^bearer\s+/, "");
    if (!secret) return false;
    const compact = secret.replace(/[^a-z0-9]/g, "");
    if (id.includes(secret) || secret.includes(id) ||
      (compact.length >= 6 && compactId.includes(compact)) ||
      (compactId.length >= 6 && compact.includes(compactId))) return true;
    // Check shared fragments from the bounded ID side, including when a relay strips a key prefix.
    if (compact.length >= 8 && compactId.length >= 8) {
      for (let i = 0; i <= compactId.length - 8; i++) {
        if (compact.includes(compactId.slice(i, i + 8))) return true;
      }
    }
    return false;
  });
}

function requestId(headers: ReadonlyMap<string, string>, data: JsonObject, apiKey: string) {
  const error = object(data.error);
  const candidates = [
    ...ID_HEADERS.map(name => headers.get(name)),
    data.request_id, data.requestId, data["request-id"], error.request_id, error.requestId, error["request-id"],
  ];
  const secrets = [apiKey, runtime.getSessionToken(), ...[data, error].flatMap(obj =>
    [obj.apiKey, obj.api_key, obj.token, obj.access_token, obj.authorization],
  )];
  return candidates.find((value): value is string => safeRequestId(value, secrets));
}

const TOOL_NAME = "ping_echo";
const PARAMETERS = { type: "object", properties: {} };
const TOOL = { name: TOOL_NAME, description: "Return pong.", parameters: PARAMETERS };

function generationRequest(protocol: ProbeProtocol, base: string, model: string, tools: boolean) {
  const prompt = tools ? "Call ping_echo once with no arguments." : "Reply only OK.";
  const limit = tools ? 96 : 64;
  const messages = [{ role: "user", content: prompt }];
  switch (protocol) {
    case "gemini":
      return {
        url: buildGeminiGenerateContentUrl(base, model.replace(/^models\//, "")),
        body: {
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: { maxOutputTokens: limit },
          ...(tools && {
            tools: [{ functionDeclarations: [{ name: TOOL_NAME, description: TOOL.description }] }],
            toolConfig: { functionCallingConfig: { mode: "ANY" } },
          }),
        },
      };
    case "anthropic_messages":
      return {
        url: buildAnthropicMessagesUrl(base),
        body: {
          model, messages, max_tokens: limit, stream: false,
          ...(tools && {
            tools: [{ name: TOOL_NAME, description: TOOL.description, input_schema: PARAMETERS }],
            tool_choice: { type: "tool", name: TOOL_NAME },
          }),
        },
      };
    case "codex_responses":
      return {
        url: `${base}/responses`,
        body: {
          model, input: prompt, max_output_tokens: limit, stream: false, store: false,
          ...(tools && { tools: [{ type: "function", ...TOOL }], tool_choice: "required" }),
        },
      };
    case "chat_completions":
      return {
        url: buildChatCompletionsUrl(base),
        body: {
          model, messages, max_tokens: limit, stream: false,
          ...(tools && { tools: [{ type: "function", function: TOOL }], tool_choice: "required" }),
        },
      };
  }
}

function classifyError(stage: Stage, status: number, data: JsonObject, raw: string): Kind {
  if (status === 0 || status === 407) return "network";
  if (status === 408 || status === 504) return "timeout";
  const error = object(data.error);
  const detail = [
    error.code, error.type, error.status, error.message, data.error, data.message, data.code,
    data.msg, data.error_msg, data.error_code, data.detail,
  ]
    .map(text).join(" ").trim() || raw.slice(0, 2048);
  const envelopeCode = typeof data.error_code === "number" ? data.error_code : Number(text(data.error_code));
  const code = status >= 200 && status < 300 ? envelopeCode : status;
  if (/content[_ -]?(?:policy|filter|moderation)|policy[_ -]?(?:violation|block)|safety[_ -]?(?:filter|policy)|risk[_ -]?control|内容审查|内容安全|风控|策略拦截/i.test(detail)) return "policy";
  if (code === 402 || /insufficient[_ -]?(?:quota|balance|credits)|billing[_ -]?hard[_ -]?limit|quota[_ -]?(?:exceeded|exhausted)|exceeded your (?:current )?quota|余额不足|额度(?:不足|耗尽)/i.test(detail)) return "quota";
  if (code === 429 || /rate[_ -]?limit|too many requests|请求过于频繁/i.test(detail)) return "rateLimit";
  if (code === 401 || code === 403 || /unauthori[sz]ed|invalid[_ -]?api[_ -]?key|authentication[_ -]?error|api_key_invalid/i.test(detail)) return "auth";
  if (stage === "models" && (status === 404 || status === 405)) return "listUnavailable";
  if (stage === "tools" && [200, 400, 422, 501].includes(status)) {
    if (/tool[_ -]?choice|functionCallingConfig|forced tool/i.test(detail)) return "toolChoice";
    if (/\btools?\b|tool_call|function[_ -]?call|input_schema|工具调用/i.test(detail)) return "toolsUnsupported";
  }
  if (stage !== "models" && (status === 404 || status === 405 || /anthropic-version|\/v1\/messages|chat\/completions|generateContent|unsupported protocol/i.test(detail))) return "protocol";
  return "http";
}

function classifyList(data: JsonObject, protocol: ProbeProtocol): Kind {
  const gemini = protocol === "gemini";
  const models = gemini ? data.models : data.data;
  if (!Array.isArray(models)) return "notList";
  if (!models.length) return "empty";
  const valid = models.every(model => {
    if (!isObject(model)) return false;
    if (gemini) return /^models\/\S+/.test(text(model.name));
    if (model.object && model.object !== "model") return false;
    if (protocol === "anthropic_messages" && model.type && model.type !== "model") return false;
    return !!text(model.id);
  });
  return valid ? "ok" : "notList";
}

function classifyGeneration(data: JsonObject, protocol: ProbeProtocol, stage: Stage): Kind {
  const choice = items(data.choices)[0];
  const message = object(choice?.message);
  const candidate = items(data.candidates)[0];
  const finish = [choice?.finish_reason, candidate?.finishReason, data.stop_reason].map(text);
  if (protocol === "codex_responses") finish.push(text(object(data.incomplete_details).reason));
  if (object(data.promptFeedback).blockReason || text(message.refusal) ||
    finish.some(reason => /^(content_filter|safety|blocklist|prohibited_content|refusal|recitation)$/i.test(reason))) return "policy";

  let content = "";
  let reasoning = false;
  let calls: JsonObject[] = [];
  let valid = false;
  switch (protocol) {
    case "chat_completions": {
      if (!Array.isArray(data.choices)) return "protocol";
      const parts = items(message.content);
      content = text(message.content) || parts.filter(p => p.type === "text").map(p => text(p.text)).join("");
      reasoning = !!(text(message.reasoning_content) || text(message.reasoning) || text(message.thinking))
        || items(message.reasoning_details).length > 0 || parts.some(p => p.type === "reasoning" || p.type === "thinking");
      calls = items(message.tool_calls);
      valid = calls.some(call => {
        const fn = object(call.function);
        return call.type === "function" && text(call.id) && fn.name === TOOL_NAME && isObject(parseJson(text(fn.arguments)));
      });
      break;
    }
    case "anthropic_messages": {
      if (!Array.isArray(data.content)) return "protocol";
      const blocks = items(data.content);
      content = blocks.filter(p => p.type === "text").map(p => text(p.text)).join("");
      reasoning = blocks.some(p => p.type === "thinking" || p.type === "redacted_thinking");
      calls = blocks.filter(p => p.type === "tool_use");
      valid = calls.some(call => text(call.id) && call.name === TOOL_NAME && isObject(call.input));
      break;
    }
    case "gemini": {
      if (!Array.isArray(data.candidates)) return "protocol";
      const parts = items(object(candidate?.content).parts);
      content = parts.filter(p => !p.thought).map(p => text(p.text)).join("");
      reasoning = parts.some(p => p.thought === true);
      calls = parts.filter(p => p.functionCall).map(p => object(p.functionCall));
      valid = calls.some(call => call.name === TOOL_NAME && (call.args === undefined || isObject(call.args)));
      break;
    }
    case "codex_responses": {
      if (!Array.isArray(data.output)) return "protocol";
      const output = items(data.output);
      const parts = output.filter(p => p.type === "message").flatMap(p => items(p.content));
      if (parts.some(p => p.type === "refusal")) return "policy";
      content = parts.filter(p => p.type === "output_text").map(p => text(p.text)).join("");
      reasoning = output.some(p => p.type === "reasoning");
      calls = output.filter(p => p.type === "function_call");
      valid = calls.some(call => text(call.call_id) && call.name === TOOL_NAME && isObject(parseJson(text(call.arguments))));
      break;
    }
  }

  const visible = content.replace(/<(think|thinking|reasoning)>[\s\S]*?(?:<\/\1>|$)/gi, "").trim();
  if (stage === "tools") {
    if (valid) return "ok";
    if (calls.length || finish.includes("MALFORMED_FUNCTION_CALL")) return "toolInvalid";
    if (visible) {
      const json = parseJson(visible.replace(/^```(?:json)?\s*|```$/gi, ""));
      return isObject(json) || Array.isArray(json) ? "toolText" : "toolsIgnored";
    }
  }
  if (visible) return "ok";
  return reasoning || content ? "reasoningOnly" : "empty";
}

type ProbeResponse = Awaited<ReturnType<typeof fetchExternalProbe>>;

function inspect(response: ProbeResponse, protocol: ProbeProtocol, stage: Stage, apiKey: string): DiagnosticResult {
  const { status, body } = response;
  const headers = new Map(Object.entries(response.headers).map(([key, value]) => [key.toLowerCase(), value]));
  const raw = body.trim();
  const parsed = parseJson(raw);
  const data = object(parsed);
  const id = requestId(headers, data, apiKey);
  const result = (kind: Kind) => ({ stage, kind, status, ...(id && { requestId: id }) });
  if (status < 200 || status >= 300 || data.error || data.type === "error" || data.success === false ||
    data.ok === false || data.status === "error" || data.status === "failed" || data.error_code) {
    return result(classifyError(stage, status, data, raw));
  }
  if (!raw || parsed === null) return result("empty");
  if ((parsed === undefined && /<(?:!doctype\s+html|html|head|body|form|title|script|meta|noscript|iframe)\b/i.test(raw.slice(0, 2048)))
    || /text\/html|application\/xhtml\+xml/i.test(headers.get("content-type") ?? "")) return result("html");
  if (parsed === undefined) return result("nonJson");
  return result(stage === "models" ? classifyList(data, protocol) : classifyGeneration(data, protocol, stage));
}

async function probeStage(
  stage: Stage, input: ModelDiagnosticInput, protocol: ProbeProtocol, signal?: AbortSignal,
): Promise<DiagnosticResult> {
  const { baseUrl, apiKey, model } = input;
  if (stage === "models" && input.supportsModelListing === false) return { stage, kind: "listUnavailable" };
  if (stage !== "models" && !model) return { stage, kind: "missingModel" };
  const base = protocol === "anthropic_messages" ? anthropicApiBase(baseUrl) : baseUrl;
  const generation = stage === "models" ? null : generationRequest(protocol, base, model, stage === "tools");
  let response: ProbeResponse;
  try {
    response = await fetchExternalProbe(generation?.url ?? base + "/models", {
      allowModelEndpoint: true,
      method: generation ? "POST" : "GET",
      headers: {
        Accept: "application/json",
        ...(generation && { "Content-Type": "application/json" }),
        ...probeAuthHeaders(protocol, apiKey),
      },
      body: generation ? JSON.stringify(generation.body) : undefined,
      signal,
    });
  } catch (error) {
    const timeout = (error instanceof DOMException || error instanceof Error) && error.name === "TimeoutError";
    return { stage, kind: timeout ? "timeout" : "network" };
  }
  return inspect(response, protocol, stage, apiKey);
}

/** Stop before another billable request on failure or when this form is no longer current. */
export async function runModelDiagnostics(input: ModelDiagnosticInput, options: Options = {}): Promise<DiagnosticResult[]> {
  const normalized = {
    ...input, apiKey: input.apiKey.trim(), baseUrl: input.baseUrl.trim().replace(/\/+$/, ""), model: input.model.trim(),
  };
  const protocol = diagnosticProtocol(normalized);
  const active = () => !options.signal?.aborted && (options.isCurrent?.() ?? true);
  const rows: DiagnosticResult[] = [];
  for (const stage of DIAGNOSTIC_STAGES) {
    if (!active()) break;
    const row: DiagnosticResult = protocol
      ? await probeStage(stage, normalized, protocol, options.signal)
      : { stage, kind: "invalidUrl" };
    if (!active()) break;
    rows.push(row);
    options.onResult?.(row);
    if (row.kind !== "ok" && row.kind !== "listUnavailable") break;
  }
  return rows;
}
