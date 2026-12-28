export const ROUTE_GUARD_CAPABILITY = "route-guard-v1";

export type CanonicalDescribeState = "pending" | "resolved" | "not_canonical" | "failed";

export class RouteUnconfirmedError extends Error {
  constructor(
    message = "无法确认当前对话的模型路由，已阻止发送。请重新读取对话模型或手动选择模型后重试。",
  ) {
    super(message);
    this.name = "RouteUnconfirmedError";
  }
}

export function isGuardedCanonicalWrite(
  method: string,
  params: Record<string, unknown>,
): boolean {
  return (
    method === "prompt.submit" ||
    method === "prompt.replace_queued" ||
    (method === "session.mutate" && params.operation === "rewind")
  );
}

/**
 * Resolve `expected_route` for guarded canonical writes (`prompt.submit`,
 * `prompt.replace_queued`, `session.mutate(rewind)`):
 * - Fails closed (`RouteUnconfirmedError`) if `runtime.describe` has not resolved
 *   or failed (never silently downgrades to unprotected writes).
 * - When `route-guard-v1` IS negotiated, requires a non-empty `expected_route`
 *   token (defense-in-depth against callers omitting the token).
 * - Strips `expected_route` ONLY when the runtime is confirmed not to advertise
 *   `route-guard-v1` (backwards-compatible with pre-P-209 Core).
 */
export function resolveGuardedExpectedRoute(
  raw: unknown,
  state: { describeState: CanonicalDescribeState; hasRouteGuard: boolean },
): string | undefined {
  const token = typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
  if (state.describeState === "pending" || state.describeState === "failed") {
    throw new RouteUnconfirmedError(
      "无法确认内核路由守卫能力，已阻止无保护写入，请重连后重试。",
    );
  }
  if (state.describeState === "resolved" && state.hasRouteGuard) {
    if (!token) {
      throw new RouteUnconfirmedError(
        "缺少服务端权威路由令牌，已阻止无保护写入。请等待模型路由确认后重试。",
      );
    }
    return token;
  }
  return undefined;
}

const KNOWN_COLON_PROVIDER_SLUGS = new Set([
  "alibaba",
  "anthropic",
  "azure",
  "bedrock",
  "cerebras",
  "cloudflare",
  "cohere",
  "copilot",
  "dashscope",
  "deepseek",
  "doubao",
  "fireworks",
  "gemini",
  "github-copilot",
  "glm",
  "google",
  "google-ai-ultra",
  "groq",
  "huggingface",
  "kimi-coding",
  "kimi-coding-cn",
  "kimi-for-coding",
  "litellm",
  "lmstudio",
  "minimax",
  "minimax-cn",
  "minimax-oauth",
  "mistral",
  "moa",
  "moonshot",
  "nous",
  "nvidia",
  "ollama",
  "openai",
  "openai-api",
  "openai-codex",
  "opencode",
  "opencode-free",
  "opencode-go",
  "opencode-zen",
  "openrouter",
  "perplexity",
  "sambanova",
  "siliconflow",
  "stepfun",
  "together",
  "vertex",
  "vllm",
  "volcengine",
  "xai",
  "xai-oauth",
  "xiaomi",
  "zai",
  "zhipu",
]);

const MODEL_TAG_SUFFIX_RE =
  /^(?:latest|free|beta|alpha|preview|exacto|extended|thinking|nitro|floor|online|cloud|mini|nano|flash|pro|lite|instruct|chat|base|code|vision|fp\d+|bf\d+|int\d+|i?q\d[\w.-]*|\d+(?:\.\d+)?[bm](?:[-_][\w.-]+)?)$/i;

/**
 * Legacy compatibility parser for string-encoded model picks (`<model> --provider <p>`
 * or `<known-provider>:<model>`). Canonical callers pass structured `{ model, provider }`
 * directly; this parser protects legacy callers against `--provider` corruption and
 * colon-bearing model IDs like `qwen3:32b` or `vendor/model:free`.
 */
export function parseProviderModelValue(raw: string): { model: string; provider?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { model: "" };

  const flagMatch = trimmed.match(/^(.*?)\s+--provider\s+(\S+)\s*$/);
  if (flagMatch) {
    const model = flagMatch[1]!.trim();
    const provider = flagMatch[2]!.trim();
    if (model && provider) return { model, provider };
  }

  const colon = trimmed.indexOf(":");
  if (colon > 0 && colon < trimmed.length - 1) {
    const prefix = trimmed.slice(0, colon).trim();
    const rest = trimmed.slice(colon + 1).trim();
    if (
      prefix &&
      rest &&
      !prefix.includes("/") &&
      !rest.startsWith("//") &&
      KNOWN_COLON_PROVIDER_SLUGS.has(prefix.toLowerCase()) &&
      !MODEL_TAG_SUFFIX_RE.test(rest)
    ) {
      return { provider: prefix, model: rest };
    }
  }
  return { model: trimmed };
}
