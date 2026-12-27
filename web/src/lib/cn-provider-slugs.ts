import { BUILTIN_PROVIDER_CATALOG } from "./provider-catalog";

// Backend CANONICAL_PROVIDERS slugs that the CN edition cares about. Sent
// to model.options as slug_filter so the gateway returns only these (the
// canonical list has 35+ entries including LM Studio, Bedrock, Azure,
// Copilot, etc. that CN users don't configure).
//
// Custom user-defined providers are always returned by the gateway, so
// this filter only restricts the canonical/built-in list. Catalog Top 5
// already comes from the local provider-catalog regardless of what the
// gateway returns.

export const CN_BACKEND_PROVIDER_SLUGS = [
  "alibaba",
  "deepseek",
  "zai",
  "kimi-coding",
  "kimi-coding-cn",
  "minimax",
  "minimax-cn",
  "minimax-oauth",
  "stepfun",
  "xiaomi",
  "anthropic",   // ANTHROPIC_API_KEY widely used even in CN edition
  "nous",
  "openai-codex",
  // 设置页「OAuth 登录」提供 Google AI Ultra 登录，Core 会将其自动注册进
  // CANONICAL_PROVIDERS；必须在白名单里放行，否则全部 Gemini Ultra 模型会被过滤。
  "google-ai-ultra",
  // 设置页「OAuth 登录」提供 xAI Grok（SuperGrok / Premium+）设备码登录；
  // 漏掉它会让已登录用户在模型选择器里一个 Grok 模型都看不到。
  "xai-oauth",
  "opencode-go",
  "opencode-free", // Older kernels advertise the anonymous route when available.
  "openrouter",  // kept as an explicit user-requested fallback aggregator
  // v0.18.0：MoA（Mixture of Agents）虚拟 provider。仅当用户配置了 MoA
  // preset 时网关才返回该行（models = preset 名列表），选中即把整个混合
  // 集合当作一个模型使用。
  "moa",
] as const;

/**
 * 实际发给 model.options 的 slug_filter：上面的白名单 + 桌面服务商目录里的全部 ID。
 *
 * 目录服务商保存到 config.providers 时以目录 ID 作 key。如果这个 ID 恰好也是内核
 * 内置服务商（gemini / xai / openai-api / nvidia 等），内核会把它当成内置行返回，
 * 不在白名单里就会被过滤掉：用户在设置里填了 Key，模型选择器却一个模型都看不到。
 * 用目录自动补齐，以后新增目录服务商不必再手动同步这里。
 */
export const MODEL_OPTIONS_SLUG_FILTER: readonly string[] = [
  ...new Set<string>([
    ...CN_BACKEND_PROVIDER_SLUGS,
    ...BUILTIN_PROVIDER_CATALOG.providers.map((provider) => provider.id),
  ]),
];

export type CnBackendProviderSlug = (typeof CN_BACKEND_PROVIDER_SLUGS)[number];
