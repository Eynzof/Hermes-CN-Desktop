import { fetchExternalJSON } from "./transport";
import { currentTextModelChoices, isDirectMiniMaxProvider, MINIMAX_TEXT_MODELS } from "./minimax-models";

export type ProviderTransport = "openai_chat" | "anthropic_messages" | "codex_responses";
export type ProviderApiMode = "chat_completions" | "anthropic_messages" | "codex_responses";

export interface ProviderCatalogModel {
  id: string;
  label?: string;
  contextWindow?: number;
  supportsVision?: boolean;
  supportsPdf?: boolean;
  supportsAudio?: boolean;
  supportsVideo?: boolean;
  supportsTools?: boolean;
  supportsReasoning?: boolean;
  supportsReasoningControl?: boolean;
  openWeights?: boolean;
}

/**
 * Partner promotion slot: the config panel's "前往官网" button opens this URL
 * (it carries our invite/aff code). Referral links change far more often than
 * API endpoints, so they are expected to be updated through the remote
 * catalog (no app release needed).
 */
export interface ProviderPromotion {
  /** Referral link (carries our invite/aff code). Opened via openExternalUrl. */
  url: string;
  /** Badge on the preset card: partner = star, prime = heart. */
  badge?: "partner" | "prime";
}

export interface ProviderPreset {
  id: string;
  name: string;
  vendor: string;
  region: "cn" | "global";
  baseUrl: string;
  apiMode: ProviderApiMode;
  transport: ProviderTransport;
  apiKeyLabel: string;
  /** Backward-compatible env names that should still be recognized as saved credentials. */
  apiKeyAliases?: string[];
  docsUrl?: string;
  /** Provider homepage (may carry a referral code). */
  websiteUrl?: string;
  /** Key into the provider icon registry; falls back to an initial-letter tile. */
  icon?: string;
  promotion?: ProviderPromotion;
  defaultModel: string;
  models: ProviderCatalogModel[];
  supportsModelListing?: boolean;
  /** True when this preset was added by the user at runtime (custom OpenAI-compat entry). */
  isCustom?: boolean;
}

export interface ProviderCatalog {
  version: string;
  providers: ProviderPreset[];
}

export interface CurrentProviderSelection {
  provider?: string;
  model?: string;
}

/**
 * 用户可读的接口格式名。目录里 Claude Code 中转与 OpenAI 兼容服务混排，
 * 界面必须把请求格式讲明白，用户才知道一个供应商到底按什么协议被请求。
 */
export function apiModeDisplayName(apiMode: ProviderApiMode): string {
  switch (apiMode) {
    case "anthropic_messages":
      return "Anthropic 格式 (Claude Code)";
    case "codex_responses":
      return "OpenAI Responses 格式";
    default:
      return "OpenAI 兼容格式";
  }
}

/** 预设卡片上的协议角标；OpenAI 兼容是默认格式，不标注以降噪。 */
export function apiModeBadgeLabel(apiMode: ProviderApiMode): string | null {
  switch (apiMode) {
    case "anthropic_messages":
      return "Claude";
    case "codex_responses":
      return "Codex";
    default:
      return null;
  }
}

/**
 * 该供应商实际会收到请求的完整端点。Base URL 的语义随格式变化（Anthropic
 * SDK 自动补 /v1/messages，OpenAI SDK 补 /chat/completions），直接把最终
 * URL 摆出来比解释规则更防呆。
 */
export function chatEndpointPreviewUrl(apiMode: ProviderApiMode, baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, "");
  if (!base) return "";
  if (
    apiMode === "chat_completions" &&
    base.includes("generativelanguage.googleapis.com") &&
    !base.endsWith("/openai")
  ) {
    return `${base}/models/{model}:generateContent`;
  }
  switch (apiMode) {
    case "anthropic_messages":
      return base.endsWith("/v1") ? `${base}/messages` : `${base}/v1/messages`;
    case "codex_responses":
      return `${base}/responses`;
    default:
      return `${base}/chat/completions`;
  }
}

/**
 * 自定义供应商 Base URL 的格式启发式，与 Core 端
 * runtime_provider._detect_api_mode_for_url 的中转站规则对齐：路径以
 * /anthropic 或 /anthropic/v1 结尾按 Anthropic 格式预选。
 */
export function detectCustomApiModeFromUrl(baseUrl: string): "chat_completions" | "anthropic_messages" {
  try {
    const path = new URL(baseUrl.trim()).pathname.replace(/\/+$/, "").toLowerCase();
    if (path.endsWith("/anthropic") || path.endsWith("/anthropic/v1")) return "anthropic_messages";
  } catch {
    // 输入中途的半截 URL —— 保持默认。
  }
  return "chat_completions";
}

export type EnvVarPreviewMap = Record<string, {
  is_set?: boolean;
  redacted_value?: string | null;
}>;

/**
 * Providers we feature first in the Chinese community edition. Any change to
 * this list reorders the Models tab list and the onboarding picker.
 */
export const TOP5_PROVIDER_IDS = [
  "deepseek",
  "minimax-cn",
  "kimi-for-coding",
  "alibaba",
] as const;

export type Top5ProviderId = (typeof TOP5_PROVIDER_IDS)[number];

const TOP5_INDEX: Record<string, number> = Object.fromEntries(
  TOP5_PROVIDER_IDS.map((id, index) => [id, index]),
);

/**
 * Three-tier ordering for the CN community edition: featured providers first
 * (in fixed order), then other CN providers (alphabetical), then everything else. Pure
 * function so it's safe to call in render and trivial to unit-test.
 */
export function sortProvidersForCnEdition(providers: ProviderPreset[]): ProviderPreset[] {
  return [...providers].sort((a, b) => {
    const aTop = TOP5_INDEX[a.id];
    const bTop = TOP5_INDEX[b.id];
    if (aTop != null && bTop != null) return aTop - bTop;
    if (aTop != null) return -1;
    if (bTop != null) return 1;
    if (a.region !== b.region) return a.region === "cn" ? -1 : 1;
    return a.name.localeCompare(b.name, "zh-Hans-CN");
  });
}

export function getProviderOrder(config: Record<string, any> | undefined): string[] {
  const desktop = asRecord(config?.desktop);
  const models = asRecord(desktop.models);
  const raw = models.provider_order;
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const order: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    order.push(id);
  }
  return order;
}

export function sortProvidersForModelsPage(
  providers: ProviderPreset[],
  config: Record<string, any> | undefined,
): ProviderPreset[] {
  const fallback = sortProvidersForCnEdition(providers);
  const byId = new Map(fallback.map((provider) => [provider.id, provider]));
  const seen = new Set<string>();
  const ordered: ProviderPreset[] = [];

  for (const id of getProviderOrder(config)) {
    const provider = byId.get(id);
    if (!provider || seen.has(id)) continue;
    seen.add(id);
    ordered.push(provider);
  }

  for (const provider of fallback) {
    if (seen.has(provider.id)) continue;
    ordered.push(provider);
  }

  return ordered;
}

export function buildProviderOrderUpdate(
  config: Record<string, any>,
  providerIds: string[],
): Record<string, any> {
  const desktop = asRecord(config.desktop);
  const models = asRecord(desktop.models);
  const seen = new Set<string>();
  const providerOrder = providerIds
    .map((id) => id.trim())
    .filter((id) => {
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    });

  return {
    ...config,
    desktop: {
      ...desktop,
      models: {
        ...models,
        provider_order: providerOrder,
      },
    },
  };
}

export function buildCustomProviderDeleteUpdate(
  config: Record<string, any>,
  providerId: string,
): Record<string, any> {
  if (!providerId.startsWith("custom:")) {
    throw new Error("只能删除你自己添加的服务商。");
  }

  const model = asRecord(config.model);
  if (String(model.provider || "") === providerId) {
    throw new Error("主模型正在使用这个服务商，请先换成其他模型再删除。");
  }

  const providers = asRecord(config.providers);
  const nextProviders = { ...providers };
  delete nextProviders[providerId];
  delete nextProviders[providerId.replace(/^custom:/i, "")];

  const legacyProviders = Array.isArray(config.custom_providers)
    ? config.custom_providers
    : [];
  const nextLegacyProviders = legacyProviders.filter((raw) => {
    const entry = asRecord(raw);
    return normalizeCustomProviderId(entry.provider_key ?? entry.name) !== providerId;
  });

  let nextConfig = buildProviderOrderUpdate(
    {
      ...config,
      providers: nextProviders,
      ...(legacyProviders.length > 0 ? { custom_providers: nextLegacyProviders } : {}),
    },
    getProviderOrder(config).filter((id) => id !== providerId),
  );

  const auxiliary = asRecord(nextConfig.auxiliary);
  let auxiliaryChanged = false;
  const nextAuxiliary: Record<string, any> = {};
  for (const [task, rawSlot] of Object.entries(auxiliary)) {
    const slot = asRecord(rawSlot);
    if (String(slot.provider || "") !== providerId) {
      nextAuxiliary[task] = rawSlot;
      continue;
    }
    const nextSlot: Record<string, any> = {
      ...slot,
      provider: "auto",
      model: "",
      base_url: "",
      extra_body: {},
    };
    delete nextSlot.api_key;
    nextAuxiliary[task] = nextSlot;
    auxiliaryChanged = true;
  }

  if (auxiliaryChanged) {
    nextConfig = {
      ...nextConfig,
      auxiliary: nextAuxiliary,
    };
  }

  return nextConfig;
}

export interface ProviderConfigInput {
  apiKey: string;
  baseUrl: string;
  model: string;
  // 用户手填的上下文窗口覆盖（token）。空串 / "0" / 非法值 = 自动探测。
  // 仅在「设为当前模型」路径落盘为顶层 model_context_length 字段。
  contextWindow?: string;
}

/**
 * 把用户在输入框里填的上下文窗口字符串解析成后端要的整数。
 * 空串 / 非数字 / 负数 → 0（= 让后端自动探测）；小数向下取整。
 */
export function parseContextWindowInput(raw: string | undefined): number {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return 0;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.floor(parsed);
}

export const BUILTIN_PROVIDER_CATALOG_VERSION = "2026.12.10.1";

/** 智谱 / Z.AI GLM 编程套餐：模型列表按账号从套餐端点 /models 读取。 */
export const CODING_PLAN_PROVIDER_IDS: ReadonlySet<string> = new Set(["zai-coding-cn", "zai-coding-global"]);

export function isCodingPlanProvider(id: string | undefined): boolean {
  return Boolean(id && CODING_PLAN_PROVIDER_IDS.has(id));
}

/**
 * 官方文档写明「所有套餐均支持」的型号（2026-12-03：docs.bigmodel.cn/cn/coding-plan/overview、
 * docs.z.ai/devpack/overview）。厂商 /models 可能晚于新型号上线，刷新结果里缺了也照样列出。
 */
export const GLM_CODING_PLAN_INCLUDED_MODELS: readonly string[] = ["glm-5.4", "glm-5.3", "glm-5.3-flash"];

export const BUILTIN_PROVIDER_CATALOG: ProviderCatalog = {
  version: BUILTIN_PROVIDER_CATALOG_VERSION,
  providers: [
    {
      id: "cp.compshare.cn",
      name: "优云智算 · Agent Plan",
      vendor: "优云智算 (Compshare)",
      region: "cn",
      baseUrl: "https://cp.compshare.cn/v1",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "COMPSHARE_API_KEY",
      icon: "compshare",
      docsUrl: "https://www.compshare.cn/",
      websiteUrl: "https://www.compshare.cn/",
      defaultModel: "deepseek-v4-flash",
      models: [
        { id: "deepseek-v4-flash", supportsTools: true },
      ],
      supportsModelListing: false,
    },
    {
      id: "modelverse",
      name: "优云智算 · API 按量付费",
      vendor: "优云智算 (Compshare)",
      region: "cn",
      baseUrl: "https://api.modelverse.cn/v1",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "COMPSHARE_API_KEY",
      icon: "compshare",
      docsUrl: "https://www.compshare.cn/",
      websiteUrl: "https://www.compshare.cn/",
      defaultModel: "deepseek-v4-flash",
      models: [
        { id: "deepseek-v4-flash", supportsTools: true },
      ],
    },
    {
      id: "alibaba",
      name: "阿里云百炼 · API 按量付费",
      vendor: "Alibaba Cloud",
      region: "cn",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "DASHSCOPE_API_KEY",
      icon: "bailian",
      websiteUrl: "https://bailian.console.aliyun.com",
      docsUrl: "https://help.aliyun.com/zh/model-studio/",
      defaultModel: "qwen3-coder-plus",
      models: [
        { id: "qwen3-coder-plus", supportsTools: true, supportsReasoning: true },
        { id: "qwen3.7-max", supportsTools: true, supportsReasoning: true },
        { id: "qwen3.7-plus", supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "qwen3-max", supportsTools: true, supportsReasoning: true },
        { id: "qwen-plus", supportsTools: true },
        { id: "qwen-max", supportsTools: true },
        { id: "qwen-vl-max", supportsVision: true },
      ],
    },
    {
      id: "alibaba-coding-cn",
      name: "阿里云百炼 · Coding Plan",
      vendor: "Alibaba Cloud",
      region: "cn",
      baseUrl: "https://coding.dashscope.aliyuncs.com/v1",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "DASHSCOPE_CODING_API_KEY",
      icon: "bailian",
      websiteUrl: "https://bailian.console.aliyun.com",
      docsUrl: "https://qwenlm.github.io/qwen-code-docs/zh/users/configuration/auth/",
      defaultModel: "qwen3-coder-plus",
      models: [
        { id: "qwen3-coder-plus", supportsTools: true },
        { id: "qwen3-coder-next", supportsTools: true },
        { id: "qwen3.5-plus", supportsTools: true, supportsReasoning: true },
        { id: "qwen3-max", supportsTools: true, supportsReasoning: true },
        { id: "glm-4.7", supportsTools: true, supportsReasoning: true },
        { id: "kimi-k2.5", supportsTools: true },
      ],
      supportsModelListing: false,
    },
    {
      id: "deepseek",
      name: "DeepSeek",
      vendor: "DeepSeek",
      region: "cn",
      baseUrl: "https://api.deepseek.com",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "DEEPSEEK_API_KEY",
      icon: "deepseek",
      websiteUrl: "https://platform.deepseek.com",
      docsUrl: "https://api-docs.deepseek.com/",
      defaultModel: "deepseek-v4-flash",
      models: [
        { id: "deepseek-v4-flash", supportsTools: true },
        { id: "deepseek-v4-pro", supportsTools: true, supportsReasoning: true },
      ],
    },
    {
      id: "zai",
      name: "智谱 GLM · API 按量付费",
      vendor: "Zhipu AI",
      region: "cn",
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "GLM_API_KEY",
      icon: "zhipu",
      websiteUrl: "https://open.bigmodel.cn",
      docsUrl: "https://docs.bigmodel.cn/",
      defaultModel: "glm-5.1",
      models: [
        { id: "glm-5.2", supportsTools: true, supportsReasoning: true },
        { id: "glm-5.1", supportsTools: true, supportsReasoning: true },
        { id: "glm-4.6", supportsTools: true, supportsReasoning: true },
        { id: "glm-4.5", supportsTools: true },
        { id: "glm-4.5v", supportsVision: true },
      ],
    },
    {
      // 上游 v0.18.0 起 canonical `zai` 指 Global 端点（api.z.ai），本地
      // `zai` 预设保持中国端点（open.bigmodel.cn）——两者 base_url 均随预设
      // 显式落盘，不依赖后端默认，语义冲突不影响功能。此条目补齐 Global
      // 变体，供海外/出海用户选择（对应上游的 Z.AI endpoint picker）。
      id: "zai-global",
      name: "Z.AI GLM · 国际版 API 按量付费",
      vendor: "Zhipu AI",
      region: "global",
      baseUrl: "https://api.z.ai/api/paas/v4",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "ZAI_API_KEY",
      icon: "zhipu",
      websiteUrl: "https://z.ai",
      docsUrl: "https://docs.z.ai/",
      defaultModel: "glm-5.1",
      models: [
        { id: "glm-5.2", supportsTools: true, supportsReasoning: true },
        { id: "glm-5.1", supportsTools: true, supportsReasoning: true },
        { id: "glm-4.6", supportsTools: true, supportsReasoning: true },
        { id: "glm-4.5", supportsTools: true },
        { id: "glm-4.5v", supportsVision: true },
      ],
    },
    {
      id: "zai-coding-cn",
      name: "智谱 GLM · Coding Plan",
      vendor: "Zhipu AI",
      region: "cn",
      baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "GLM_CODING_API_KEY",
      icon: "zhipu",
      websiteUrl: "https://open.bigmodel.cn",
      docsUrl: "https://docs.bigmodel.cn/cn/api/introduction",
      defaultModel: "glm-5.4",
      // Coding Plan, 2026-12-03: docs.bigmodel.cn/cn/coding-plan/overview
      // (GLM-5.4 / GLM-5.3 / GLM-5.3-Flash in every plan; GLM-5.4 is 1M context).
      // FlashX is exposed on some live lists but is not a documented plan entitlement.
      models: [
        { id: "glm-5.4", contextWindow: 1_048_576, supportsVision: true, supportsTools: true, supportsReasoning: true },
        { id: "glm-5.3", supportsTools: true, supportsReasoning: true },
        { id: "glm-5.3-flash", supportsVision: true, supportsTools: true, supportsReasoning: true },
        { id: "glm-5.3-flashx", supportsTools: true, supportsReasoning: true },
        { id: "glm-5.2", supportsTools: true, supportsReasoning: true },
        { id: "glm-5.1", supportsTools: true, supportsReasoning: true },
        { id: "glm-4.7", supportsTools: true, supportsReasoning: true },
        { id: "glm-4.6", supportsTools: true, supportsReasoning: true },
      ],
      supportsModelListing: true,
    },
    {
      // Z.AI 国际版 GLM Coding Plan（api.z.ai）。与国内版是两套账号和 Key，
      // 也不能用按量付费端点（/api/paas/v4）代替：那里没有 GLM-5.4，且按余额计费。
      id: "zai-coding-global",
      name: "Z.AI GLM · Coding Plan 国际版",
      vendor: "Zhipu AI",
      region: "global",
      baseUrl: "https://api.z.ai/api/coding/paas/v4",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "ZAI_CODING_API_KEY",
      icon: "zhipu",
      websiteUrl: "https://z.ai/subscribe",
      docsUrl: "https://docs.z.ai/devpack/overview",
      defaultModel: "glm-5.4",
      // 2026-12-03: docs.z.ai/devpack/overview + docs.z.ai/guides/llm/glm-5.4
      models: [
        { id: "glm-5.4", contextWindow: 1_048_576, supportsVision: true, supportsTools: true, supportsReasoning: true },
        { id: "glm-5.3", supportsTools: true, supportsReasoning: true },
        { id: "glm-5.3-flash", supportsVision: true, supportsTools: true, supportsReasoning: true },
        { id: "glm-5.2", supportsTools: true, supportsReasoning: true },
        { id: "glm-5.1", supportsTools: true, supportsReasoning: true },
        { id: "glm-4.7", supportsTools: true, supportsReasoning: true },
      ],
      supportsModelListing: true,
    },
    {
      id: "kimi-for-coding",
      name: "Kimi / Moonshot",
      vendor: "Moonshot AI",
      region: "cn",
      baseUrl: "https://api.moonshot.cn/v1",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "KIMI_API_KEY",
      icon: "kimi",
      websiteUrl: "https://www.kimi.com/code",
      docsUrl: "https://platform.moonshot.cn/docs",
      defaultModel: "kimi-k3",
      models: [
        { id: "kimi-k3", contextWindow: 1_000_000, supportsTools: true, supportsReasoning: true, supportsVision: true },
        { id: "kimi-k2.7-code-highspeed", contextWindow: 262_144, supportsTools: true, supportsReasoning: true, supportsVision: true },
        { id: "kimi-k2.7-code", contextWindow: 262_144, supportsTools: true, supportsReasoning: true, supportsVision: true },
        { id: "kimi-k2.6", contextWindow: 262_144, supportsTools: true, supportsReasoning: true, supportsVision: true },
        { id: "kimi-k2-0905-preview", supportsTools: true },
        { id: "kimi-latest", supportsTools: true },
        { id: "moonshot-v1-128k" },
        { id: "moonshot-v1-32k" },
      ],
    },
    {
      id: "stepfun",
      name: "阶跃星辰 · API 按量付费",
      vendor: "StepFun",
      region: "cn",
      baseUrl: "https://api.stepfun.com/v1",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "STEP_API_KEY",
      icon: "stepfun",
      websiteUrl: "https://platform.stepfun.com",
      docsUrl: "https://platform.stepfun.com/docs/zh/guides/developer/openai",
      defaultModel: "step-3.7-flash",
      models: [
        { id: "step-3.7-flash", supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "step-3.5-flash", supportsTools: true, supportsReasoning: true },
      ],
    },
    {
      id: "stepfun-step-plan",
      name: "阶跃星辰 · Step Plan",
      vendor: "StepFun",
      region: "cn",
      baseUrl: "https://api.stepfun.ai/step_plan/v1",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "STEP_PLAN_API_KEY",
      icon: "stepfun",
      websiteUrl: "https://platform.stepfun.com",
      docsUrl: "https://platform.stepfun.ai/docs/en/step-plan/quick-start",
      defaultModel: "step-3.7-flash",
      models: [
        { id: "step-3.7-flash", supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "step-3.5-flash", supportsTools: true, supportsReasoning: true },
      ],
      supportsModelListing: false,
    },
    {
      id: "volcengine-ark",
      name: "火山方舟 · API 按量付费",
      vendor: "Volcengine",
      region: "cn",
      baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "ARK_API_KEY",
      icon: "volcengine",
      websiteUrl: "https://console.volcengine.com/ark",
      docsUrl: "https://www.volcengine.com/docs/82379/1554709",
      defaultModel: "doubao-seed-2-0-lite-260428",
      models: [
        { id: "doubao-seed-2-0-lite-260428", supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "doubao-seed-2-0-mini-260428", supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "doubao-seed-2-0-pro-260215", supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "doubao-seed-2-0-lite-260215", supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "doubao-seed-1-8-251228", supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "doubao-seed-1-6-251015", supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "doubao-seed-1-6-flash-250828", supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "doubao-1-5-pro-32k-250115", supportsTools: true },
        { id: "deepseek-v4-pro-260425", supportsTools: true, supportsReasoning: true },
        { id: "deepseek-v4-flash-260425", supportsTools: true, supportsReasoning: true },
        { id: "deepseek-v3-2-251201", supportsTools: true, supportsReasoning: true },
      ],
      supportsModelListing: false,
    },
    {
      id: "volcengine-ark-coding",
      name: "火山方舟 · Coding Plan",
      vendor: "Volcengine",
      region: "cn",
      baseUrl: "https://ark.cn-beijing.volces.com/api/coding/v3",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "ARK_CODING_API_KEY",
      icon: "volcengine",
      websiteUrl: "https://www.volcengine.com/activity/codingplan",
      docsUrl: "https://developer.volcengine.com/articles/7615528054736945158",
      defaultModel: "ark-code-latest",
      models: [
        { id: "ark-code-latest", supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "doubao-seed-2.0-code", supportsTools: true },
        { id: "doubao-seed-2.0-pro", supportsTools: true },
        { id: "doubao-seed-2.0-lite", supportsTools: true },
        { id: "doubao-seed-code", supportsTools: true },
        { id: "glm-4.7", supportsTools: true, supportsReasoning: true },
        { id: "deepseek-v3.2", supportsTools: true, supportsReasoning: true },
        { id: "kimi-k2.5", supportsTools: true },
      ],
      supportsModelListing: false,
    },
    {
      id: "minimax-cn",
      name: "MiniMax · API",
      vendor: "MiniMax",
      region: "cn",
      baseUrl: "https://api.minimaxi.com/anthropic",
      apiMode: "anthropic_messages",
      transport: "anthropic_messages",
      apiKeyLabel: "MINIMAX_CN_API_KEY",
      icon: "minimax",
      websiteUrl: "https://platform.minimaxi.com",
      docsUrl: "https://platform.minimaxi.com/document",
      defaultModel: "MiniMax-M3.1-Flash",
      models: [
        { id: "MiniMax-M3.1-Flash", contextWindow: 1_000_000, supportsTools: true, supportsReasoning: true },
        { id: "MiniMax-M4", contextWindow: 1_000_000, supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "MiniMax-M3", contextWindow: 1_000_000, supportsTools: true, supportsReasoning: true },
      ],
      supportsModelListing: false,
    },
    {
      id: "baidu-qianfan",
      name: "百度智能云千帆",
      vendor: "Baidu Cloud",
      region: "cn",
      baseUrl: "https://qianfan.baidubce.com/v2",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "QIANFAN_API_KEY",
      icon: "baidu",
      websiteUrl: "https://console.bce.baidu.com/qianfan",
      docsUrl: "https://cloud.baidu.com/doc/WENXINWORKSHOP/index.html",
      defaultModel: "ernie-4.5-turbo-128k",
      models: [
        { id: "ernie-4.5-turbo-128k", supportsTools: true },
        { id: "ernie-x1-turbo-32k", supportsReasoning: true },
        { id: "ernie-4.0-turbo-8k" },
      ],
    },
    {
      id: "tencent-hunyuan",
      name: "腾讯混元",
      vendor: "Tencent Cloud",
      region: "cn",
      baseUrl: "https://api.hunyuan.cloud.tencent.com/v1",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "HUNYUAN_API_KEY",
      icon: "hunyuan",
      websiteUrl: "https://cloud.tencent.com/product/hunyuan",
      docsUrl: "https://cloud.tencent.com/document/product/1729",
      defaultModel: "hunyuan-turbos-latest",
      models: [
        { id: "hunyuan-turbos-latest", supportsTools: true },
        { id: "hunyuan-large", supportsTools: true },
        { id: "hunyuan-vision", supportsVision: true },
      ],
    },
    {
      id: "xiaomi",
      name: "小米 MiMo · API 按量付费",
      vendor: "Xiaomi",
      region: "cn",
      baseUrl: "https://api.xiaomimimo.com/v1",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "XIAOMI_API_KEY",
      icon: "xiaomi-mimo",
      websiteUrl: "https://platform.xiaomimimo.com",
      apiKeyAliases: ["MIMO_API_KEY"],
      docsUrl: "https://platform.xiaomimimo.com/docs/en-US/api/chat/openai-api",
      defaultModel: "mimo-v2.6-pro",
      models: [
        { id: "mimo-v2.6-pro", supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "mimo-v2.6-flash", supportsTools: true, supportsVision: true, supportsReasoning: true },
      ],
    },
    {
      id: "xiaomi-token-plan",
      name: "小米 MiMo · Token Plan",
      vendor: "Xiaomi",
      region: "cn",
      baseUrl: "https://token-plan-cn.xiaomimimo.com/v1",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "XIAOMI_TOKEN_PLAN_API_KEY",
      icon: "xiaomi-mimo",
      websiteUrl: "https://platform.xiaomimimo.com/#/token-plan",
      docsUrl: "https://platform.xiaomimimo.com/#/console/plan-manage",
      defaultModel: "mimo-v2.6-pro",
      models: [
        { id: "mimo-v2.6-pro", label: "MiMo v2.6 Pro", supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "mimo-v2.6-flash", label: "MiMo v2.6 Flash", supportsTools: true, supportsVision: true, supportsReasoning: true },
      ],
      supportsModelListing: false,
    },
    {
      id: "siliconflow",
      name: "硅基流动 SiliconFlow",
      vendor: "SiliconFlow",
      region: "cn",
      baseUrl: "https://api.siliconflow.cn/v1",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "SILICONFLOW_API_KEY",
      icon: "siliconflow",
      websiteUrl: "https://cloud.siliconflow.cn",
      docsUrl: "https://docs.siliconflow.cn/",
      defaultModel: "Qwen/Qwen3-Coder-480B-A35B-Instruct",
      models: [
        { id: "Qwen/Qwen3-Coder-480B-A35B-Instruct", supportsTools: true },
        { id: "zai-org/GLM-5.2", supportsTools: true, supportsReasoning: true },
        { id: "deepseek-ai/DeepSeek-V4-Pro", contextWindow: 1_049_000, supportsTools: true, supportsReasoning: true },
        { id: "deepseek-ai/DeepSeek-V4-Flash", contextWindow: 1_049_000, supportsTools: true, supportsReasoning: true },
        { id: "deepseek-ai/DeepSeek-V3.2", supportsTools: true },
        { id: "deepseek-ai/DeepSeek-R1", supportsReasoning: true },
      ],
    },
    {
      id: "modelscope",
      name: "魔搭 ModelScope",
      vendor: "ModelScope",
      region: "cn",
      baseUrl: "https://api-inference.modelscope.cn/v1",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "MODELSCOPE_API_KEY",
      icon: "modelscope",
      websiteUrl: "https://modelscope.cn",
      docsUrl: "https://modelscope.cn/docs/model-service/API-Inference/intro",
      defaultModel: "Qwen/Qwen3-Coder-480B-A35B-Instruct",
      models: [
        { id: "Qwen/Qwen3-Coder-480B-A35B-Instruct", supportsTools: true },
        { id: "Qwen/Qwen3-235B-A22B-Instruct-2507", supportsTools: true },
        { id: "deepseek-ai/DeepSeek-V3.2", supportsTools: true },
      ],
    },
    {
      id: "sensenova",
      name: "商汤日日新 SenseNova",
      vendor: "商汤科技",
      region: "cn",
      baseUrl: "https://token.sensenova.cn/v1",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "SENSENOVA_API_KEY",
      icon: "sensenova",
      websiteUrl: "https://www.sensenova.cn/",
      docsUrl: "https://platform.sensenova.cn/docs",
      defaultModel: "sensenova-6.7-flash-lite",
      models: [
        { id: "sensenova-6.7-flash-lite", label: "SenseNova 6.7 Flash-Lite", contextWindow: 262_144, supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "deepseek-v4-flash", label: "DeepSeek V4 Flash", contextWindow: 1_000_000, supportsTools: true, supportsReasoning: true },
      ],
      supportsModelListing: false,
    },
    {
      id: "gemini",
      name: "Google Gemini",
      vendor: "Google",
      region: "global",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "GEMINI_API_KEY",
      apiKeyAliases: ["GOOGLE_API_KEY"],
      icon: "gemini",
      websiteUrl: "https://aistudio.google.com/",
      docsUrl: "https://ai.google.dev/gemini-api/docs/text-generation",
      defaultModel: "gemini-3.5-flash",
      models: [
        // 2026-11-22 核对官方 API 型号和能力：https://aistudio.google.com/docs/models
        { id: "gemini-4-carbon", label: "Gemini 4 Carbon", contextWindow: 1_048_576, supportsTools: true, supportsVision: true, supportsPdf: true, supportsAudio: true, supportsVideo: true, supportsReasoning: true },
        { id: "gemini-4-neon", label: "Gemini 4 Neon", contextWindow: 1_048_576, supportsTools: true, supportsVision: true, supportsPdf: true, supportsAudio: true, supportsVideo: true, supportsReasoning: true },
        { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", contextWindow: 1_048_576, supportsTools: true, supportsVision: true, supportsPdf: true, supportsAudio: true, supportsVideo: true, supportsReasoning: true },
        { id: "gemini-4-argon", label: "Gemini 4 Argon", contextWindow: 1_048_576, supportsTools: true, supportsVision: true, supportsPdf: true, supportsAudio: true, supportsVideo: true, supportsReasoning: true },
        { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash", contextWindow: 1_048_576, supportsTools: true, supportsVision: true, supportsPdf: true, supportsAudio: true, supportsVideo: true, supportsReasoning: true },
        { id: "gemini-3.6-flash", label: "Gemini 3.6 Flash", contextWindow: 1_048_576, supportsTools: true, supportsVision: true, supportsPdf: true, supportsAudio: true, supportsVideo: true, supportsReasoning: true },
        { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite", contextWindow: 1_048_576, supportsTools: true, supportsVision: true, supportsPdf: true, supportsAudio: true, supportsVideo: true, supportsReasoning: true },
        { id: "gemini-3.5-flash", label: "Gemini 3.5 Flash", contextWindow: 1_000_000, supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "gemini-3.1-pro-preview", label: "Gemini 3.1 Pro Preview", contextWindow: 1_000_000, supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "gemini-3.1-flash-lite", label: "Gemini 3.1 Flash-Lite", contextWindow: 1_000_000, supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "gemini-3-flash-preview", label: "Gemini 3 Flash Preview", contextWindow: 1_000_000, supportsTools: true, supportsVision: true, supportsReasoning: true },
      ],
      supportsModelListing: false,
    },
    {
      id: "openai-api",
      name: "OpenAI API",
      vendor: "OpenAI",
      region: "global",
      baseUrl: "https://api.openai.com/v1",
      apiMode: "codex_responses",
      transport: "codex_responses",
      apiKeyLabel: "OPENAI_API_KEY",
      icon: "openai",
      websiteUrl: "https://platform.openai.com/",
      docsUrl: "https://developers.openai.com/api/docs/models",
      defaultModel: "gpt-5.6-sol",
      models: [
        { id: "gpt-5.6-sol", label: "GPT-5.6 Sol", contextWindow: 1_050_000, supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "gpt-5.6-terra", label: "GPT-5.6 Terra", contextWindow: 1_050_000, supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "gpt-5.6-luna", label: "GPT-5.6 Luna", contextWindow: 1_050_000, supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "gpt-5.5", label: "GPT-5.5", supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "gpt-5.5-pro", label: "GPT-5.5 Pro", supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "gpt-5.4-mini", label: "GPT-5.4 Mini", supportsTools: true, supportsVision: true, supportsReasoning: true },
      ],
    },
    {
      id: "anthropic",
      name: "Anthropic Claude",
      vendor: "Anthropic",
      region: "global",
      baseUrl: "https://api.anthropic.com",
      apiMode: "anthropic_messages",
      transport: "anthropic_messages",
      apiKeyLabel: "ANTHROPIC_API_KEY",
      apiKeyAliases: ["ANTHROPIC_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"],
      icon: "anthropic",
      websiteUrl: "https://console.anthropic.com/",
      docsUrl: "https://platform.claude.com/docs/en/about-claude/models/overview",
      defaultModel: "claude-opus-4-8",
      models: [
        // 2026-11-22 核对官方 API 型号和能力：https://platform.claude.com/docs/en/models/overview
        { id: "claude-opus-5-5", label: "Claude Opus 5.5", contextWindow: 1_000_000, supportsTools: true, supportsVision: true, supportsPdf: true, supportsReasoning: true },
        { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", contextWindow: 1_000_000, supportsTools: true, supportsVision: true, supportsPdf: true, supportsReasoning: true },
        { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", contextWindow: 1_000_000, supportsTools: true, supportsVision: true, supportsPdf: true, supportsReasoning: true },
        { id: "claude-fable-5-2", label: "Claude Fable 5.2", contextWindow: 1_000_000, supportsTools: true, supportsVision: true, supportsPdf: true, supportsReasoning: true },
        { id: "claude-fable-5", label: "Claude Fable 5", contextWindow: 1_000_000, supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "claude-opus-4-8", label: "Claude Opus 4.8", contextWindow: 1_000_000, supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "claude-sonnet-5", label: "Claude Sonnet 5", contextWindow: 1_000_000, supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5", contextWindow: 200_000, supportsTools: true, supportsVision: true, supportsReasoning: true },
      ],
      supportsModelListing: true,
    },
    {
      id: "agnes",
      name: "Agnes AI",
      vendor: "Agnes AI",
      region: "global",
      baseUrl: "https://apihub.agnes-ai.com/v1",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "AGNES_API_KEY",
      icon: "agnes",
      websiteUrl: "https://platform.agnes-ai.com/",
      docsUrl: "https://agnes-ai.com/doc/overview",
      defaultModel: "agnes-2.0-flash",
      models: [
        { id: "agnes-2.0-flash", label: "Agnes 2.0 Flash", contextWindow: 256_000, supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "agnes-1.5-flash", label: "Agnes 1.5 Flash", contextWindow: 256_000, supportsVision: true },
      ],
      supportsModelListing: false,
    },
    {
      id: "xai",
      name: "xAI Grok",
      vendor: "xAI",
      region: "global",
      baseUrl: "https://api.x.ai/v1",
      apiMode: "codex_responses",
      transport: "codex_responses",
      apiKeyLabel: "XAI_API_KEY",
      icon: "xai",
      websiteUrl: "https://console.x.ai/",
      docsUrl: "https://docs.x.ai/developers/models",
      defaultModel: "grok-build-0.1",
      models: [
        { id: "grok-build-0.1", label: "Grok Build 0.1", contextWindow: 256_000, supportsTools: true, supportsReasoning: true },
        { id: "grok-4.5", label: "Grok 4.5", contextWindow: 500_000, supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "grok-4.3", label: "Grok 4.3", contextWindow: 1_000_000, supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "grok-4.20-0309-reasoning", label: "Grok 4.20 Reasoning", contextWindow: 1_000_000, supportsTools: true, supportsVision: true, supportsReasoning: true },
        { id: "grok-4.20-0309-non-reasoning", label: "Grok 4.20 Non-Reasoning", contextWindow: 1_000_000, supportsTools: true, supportsVision: true },
        { id: "grok-4.20-multi-agent-0309", label: "Grok 4.20 Multi-Agent", contextWindow: 1_000_000, supportsTools: true, supportsReasoning: true },
      ],
    },
    {
      id: "openrouter",
      name: "OpenRouter",
      vendor: "OpenRouter",
      region: "global",
      baseUrl: "https://openrouter.ai/api/v1",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "OPENROUTER_API_KEY",
      icon: "openrouter",
      websiteUrl: "https://openrouter.ai",
      docsUrl: "https://openrouter.ai/docs/api-reference/overview",
      defaultModel: "openrouter/auto",
      models: [
        { id: "openrouter/auto", supportsTools: true, supportsVision: true },
      ],
    },
    {
      id: "longcat",
      name: "Longcat",
      vendor: "美团 Longcat",
      region: "cn",
      baseUrl: "https://api.longcat.chat/openai/v1",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "LONGCAT_API_KEY",
      icon: "longcat",
      websiteUrl: "https://longcat.chat/platform",
      defaultModel: "LongCat-2.0",
      models: [
        { id: "LongCat-2.0", label: "LongCat 2.0", supportsTools: true },
      ],
    },
    {
      id: "nvidia",
      name: "Nvidia NIM",
      vendor: "NVIDIA",
      region: "global",
      baseUrl: "https://integrate.api.nvidia.com/v1",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "NVIDIA_API_KEY",
      icon: "nvidia",
      websiteUrl: "https://build.nvidia.com",
      defaultModel: "moonshotai/kimi-k2.5",
      models: [
        { id: "moonshotai/kimi-k2.5", label: "Moonshot Kimi K2.5", supportsTools: true },
      ],
    },
    {
      id: "opencode-go",
      name: "OpenCode Go",
      vendor: "OpenCode",
      region: "global",
      baseUrl: "https://opencode.ai/zen/go/v1",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "OPENCODE_GO_API_KEY",
      icon: "opencode-go",
      websiteUrl: "https://opencode.ai/go",
      defaultModel: "glm-5.2",
      models: [
        { id: "glm-5.2", label: "GLM 5.2", contextWindow: 204800, supportsTools: true },
        { id: "glm-5.1", label: "GLM 5.1", contextWindow: 204800, supportsTools: true },
        { id: "kimi-k2.7-code", label: "Kimi K2.7 Code", contextWindow: 262144, supportsTools: true },
        { id: "deepseek-v4-pro", label: "DeepSeek V4 Pro", supportsTools: true },
        { id: "deepseek-v4-flash", label: "DeepSeek V4 Flash", supportsTools: true },
        { id: "mimo-v2.5-pro", label: "MiMo V2.5 Pro", contextWindow: 1048576, supportsTools: true },
      ],
    },
    {
      // 中转站类合作伙伴。promotion.url 带我们的邀请码；文案/链接的日常
      // 更新走远端 catalog 下发覆盖，不必发版。
      id: "packycode",
      name: "PackyCode",
      vendor: "PackyCode",
      region: "cn",
      baseUrl: "https://www.packyapi.com",
      apiMode: "anthropic_messages",
      transport: "anthropic_messages",
      apiKeyLabel: "PACKYCODE_API_KEY",
      icon: "packycode",
      websiteUrl: "https://www.packyapi.com",
      promotion: {
        url: "https://www.packyapi.com/register?aff=3lj3",
        badge: "partner",
      },
      defaultModel: "claude-opus-4-8",
      models: [
        { id: "claude-opus-4-8", label: "Claude Opus 4.8", supportsTools: true, supportsVision: true },
        { id: "claude-sonnet-5", label: "Claude Sonnet 5", supportsTools: true, supportsVision: true },
        { id: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5", supportsTools: true, supportsVision: true },
      ],
      supportsModelListing: false,
    },
    {
      id: "ccsub",
      name: "CCSub",
      vendor: "CCSub",
      region: "cn",
      baseUrl: "https://www.ccsub.net/v1",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "CCSUB_API_KEY",
      icon: "ccsub",
      websiteUrl: "https://www.ccsub.net",
      promotion: {
        url: "https://www.ccsub.net/register?ref=2QRN9EJ8",
        badge: "partner",
      },
      defaultModel: "gpt-5.5",
      models: [
        { id: "gpt-5.5", label: "GPT-5.5", contextWindow: 400000, supportsTools: true },
      ],
    },
    {
      id: "apikeyfun",
      name: "APIKEY.FUN",
      vendor: "APIKEY.FUN",
      region: "cn",
      baseUrl: "https://api.apikey.fun",
      apiMode: "anthropic_messages",
      transport: "anthropic_messages",
      apiKeyLabel: "APIKEYFUN_API_KEY",
      icon: "apikeyfun",
      websiteUrl: "https://apikey.fun",
      promotion: {
        url: "https://apikey.fun/register?aff=38U8BP5JSMDX",
        badge: "partner",
      },
      defaultModel: "claude-opus-4-8",
      models: [
        { id: "claude-opus-4-8", label: "Claude Opus 4.8", contextWindow: 1000000, supportsTools: true, supportsVision: true },
        { id: "claude-sonnet-5", label: "Claude Sonnet 5", contextWindow: 1000000, supportsTools: true, supportsVision: true },
        { id: "claude-haiku-4-5", label: "Claude Haiku 4.5", contextWindow: 200000, supportsTools: true, supportsVision: true },
      ],
      supportsModelListing: false,
    },
    {
      // 官网/邀请链接用 aigocode.app（我们的推广链接所在域名），API 端点
      // 沿用 cc-switch 验证过的 api.aigocode.com。
      id: "aigocode",
      name: "AIGoCode",
      vendor: "AIGoCode",
      region: "cn",
      baseUrl: "https://api.aigocode.com",
      apiMode: "anthropic_messages",
      transport: "anthropic_messages",
      apiKeyLabel: "AIGOCODE_API_KEY",
      icon: "aigocode",
      websiteUrl: "https://aigocode.app",
      promotion: {
        url: "https://aigocode.app/invite/VJE7ZWQA",
        badge: "partner",
      },
      defaultModel: "claude-opus-4-8",
      models: [
        { id: "claude-opus-4-8", label: "Claude Opus 4.8", supportsTools: true, supportsVision: true },
        { id: "claude-sonnet-5", label: "Claude Sonnet 5", supportsTools: true, supportsVision: true },
        { id: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5", supportsTools: true, supportsVision: true },
      ],
      supportsModelListing: false,
    },
    {
      id: "rightcode",
      name: "RightCode",
      vendor: "RightCode",
      region: "cn",
      baseUrl: "https://www.right.codes/claude",
      apiMode: "anthropic_messages",
      transport: "anthropic_messages",
      apiKeyLabel: "RIGHTCODE_API_KEY",
      icon: "rightcode",
      websiteUrl: "https://www.right.codes",
      promotion: {
        url: "https://right.codes/register?aff=e4158139",
        badge: "partner",
      },
      defaultModel: "claude-opus-4-8",
      models: [
        { id: "claude-opus-4-8", label: "Claude Opus 4.8", supportsTools: true, supportsVision: true },
        { id: "claude-sonnet-5", label: "Claude Sonnet 5", supportsTools: true, supportsVision: true },
        { id: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5", supportsTools: true, supportsVision: true },
      ],
      supportsModelListing: false,
    },
    {
      id: "aicodemirror",
      name: "AICodeMirror",
      vendor: "AICodeMirror",
      region: "cn",
      baseUrl: "https://api.aicodemirror.com/api/claudecode",
      apiMode: "anthropic_messages",
      transport: "anthropic_messages",
      apiKeyLabel: "AICODEMIRROR_API_KEY",
      icon: "aicodemirror",
      websiteUrl: "https://www.aicodemirror.com",
      promotion: {
        url: "https://www.aicodemirror.com/register?invitecode=JPDYK7",
        badge: "partner",
      },
      defaultModel: "claude-opus-4-8",
      models: [
        { id: "claude-opus-4-8", label: "Claude Opus 4.8", supportsTools: true, supportsVision: true },
        { id: "claude-sonnet-5", label: "Claude Sonnet 5", supportsTools: true, supportsVision: true },
        { id: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5", supportsTools: true, supportsVision: true },
      ],
      supportsModelListing: false,
    },
    {
      // 官网/邀请链接用 sssaicode.com（我们的推广链接所在域名），API 端点
      // 沿用 cc-switch 验证过的 node-hk.sssaicodeapi.com。
      id: "sssaicode",
      name: "SSSAiCode",
      vendor: "SSSAiCode",
      region: "cn",
      baseUrl: "https://node-hk.sssaicodeapi.com/api",
      apiMode: "anthropic_messages",
      transport: "anthropic_messages",
      apiKeyLabel: "SSSAICODE_API_KEY",
      icon: "sssaicode",
      websiteUrl: "https://sssaicode.com",
      promotion: {
        url: "https://sssaicode.com/register?ref=Y687IE",
        badge: "partner",
      },
      defaultModel: "claude-opus-4-8",
      models: [
        { id: "claude-opus-4-8", label: "Claude Opus 4.8", supportsTools: true, supportsVision: true },
        { id: "claude-sonnet-5", label: "Claude Sonnet 5", supportsTools: true, supportsVision: true },
        { id: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5", supportsTools: true, supportsVision: true },
      ],
      supportsModelListing: false,
    },
    {
      id: "micu",
      name: "Micu",
      vendor: "Micu",
      region: "cn",
      baseUrl: "https://www.micuapi.ai",
      apiMode: "anthropic_messages",
      transport: "anthropic_messages",
      apiKeyLabel: "MICU_API_KEY",
      icon: "micu",
      websiteUrl: "https://www.micuapi.ai",
      promotion: {
        url: "https://www.micuapi.ai/register?aff=9v98",
        badge: "partner",
      },
      defaultModel: "claude-opus-4-8",
      models: [
        { id: "claude-opus-4-8", label: "Claude Opus 4.8", supportsTools: true, supportsVision: true },
        { id: "claude-sonnet-5", label: "Claude Sonnet 5", supportsTools: true, supportsVision: true },
        { id: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5", supportsTools: true, supportsVision: true },
      ],
      supportsModelListing: false,
    },
    {
      id: "nekocode",
      name: "NekoCode",
      vendor: "NekoCode",
      region: "cn",
      baseUrl: "https://nekocode.ai/v1",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "NEKOCODE_API_KEY",
      icon: "nekocode",
      websiteUrl: "https://nekocode.ai",
      promotion: {
        url: "https://nekocode.ai?aff=WX7PPCLT",
        badge: "partner",
      },
      defaultModel: "gpt-5.5",
      models: [
        { id: "gpt-5.5", label: "GPT-5.5", supportsTools: true },
      ],
    },
    {
      id: "cubence",
      name: "Cubence",
      vendor: "Cubence",
      region: "cn",
      baseUrl: "https://api.cubence.com",
      apiMode: "anthropic_messages",
      transport: "anthropic_messages",
      apiKeyLabel: "CUBENCE_API_KEY",
      icon: "cubence",
      websiteUrl: "https://cubence.com",
      promotion: {
        url: "https://cubence.com/signup?code=SCGAKBEG",
        badge: "partner",
      },
      defaultModel: "claude-opus-4-8",
      models: [
        { id: "claude-opus-4-8", label: "Claude Opus 4.8", supportsTools: true, supportsVision: true },
        { id: "claude-sonnet-5", label: "Claude Sonnet 5", supportsTools: true, supportsVision: true },
        { id: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5", supportsTools: true, supportsVision: true },
      ],
      supportsModelListing: false,
    },
  ],
};

function asRecord(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, any>
    : {};
}

function normalizeCustomProviderId(value: unknown): string {
  const name = String(value ?? "")
    .trim()
    .replace(/^custom:/i, "")
    .toLowerCase()
    .replace(/\s+/g, "-");
  return name ? `custom:${name}` : "";
}

function configuredProviderApiMode(entry: Record<string, any>): ProviderApiMode {
  const mode = String(entry.api_mode ?? entry.transport ?? "").trim();
  if (mode === "anthropic_messages" || mode === "codex_responses") return mode;
  return "chat_completions";
}

function configuredProviderModels(entry: Record<string, any>): ProviderCatalogModel[] {
  const models = asRecord(entry.models);
  return Object.entries(models).map(([id, raw]) => {
    const metadata = asRecord(raw);
    const contextWindow = Number(metadata.context_length ?? metadata.contextWindow ?? 0);
    return {
      id,
      ...(Number.isFinite(contextWindow) && contextWindow > 0 ? { contextWindow } : {}),
      ...(typeof metadata.supports_vision === "boolean" ? { supportsVision: metadata.supports_vision } : {}),
      ...(typeof metadata.supports_tools === "boolean" ? { supportsTools: metadata.supports_tools } : {}),
      ...(typeof metadata.supports_reasoning === "boolean" ? { supportsReasoning: metadata.supports_reasoning } : {}),
    };
  });
}

export function configuredProviderBaseUrl(entry: Record<string, any>): string {
  return String(entry.base_url ?? entry.url ?? entry.api ?? "").trim();
}

function customProviderPreset(
  id: string,
  entry: Record<string, any>,
  current: CurrentProviderSelection | undefined,
): ProviderPreset {
  const models = configuredProviderModels(entry);
  const currentModel = current?.provider === id ? String(current.model ?? "").trim() : "";
  const defaultModel = String(entry.model ?? entry.default_model ?? "").trim()
    || currentModel
    || models[0]?.id
    || "";
  if (defaultModel && !models.some((model) => model.id === defaultModel)) {
    models.unshift({ id: defaultModel, supportsTools: true });
  }
  const apiMode = configuredProviderApiMode(entry);
  const baseUrl = configuredProviderBaseUrl(entry);

  return {
    id,
    name: String(entry.name ?? "").trim() || id.replace(/^custom:/, ""),
    vendor: isLocalProviderBaseUrl(baseUrl) ? "本地部署" : "自定义",
    region: "cn",
    baseUrl,
    apiMode,
    transport: apiMode === "anthropic_messages"
      ? "anthropic_messages"
      : apiMode === "codex_responses"
        ? "codex_responses"
        : "openai_chat",
    apiKeyLabel: "API Key",
    defaultModel,
    models,
    isCustom: true,
  };
}

/**
 * Build the Models-page custom cards from both Core config generations.
 *
 * CLI-created endpoints still live in the list-shaped `custom_providers`, while
 * newer dashboard saves use the keyed `providers` map. Core deliberately reads
 * both; the desktop must do the same or a working CLI endpoint disappears here.
 */
export function customProviderPresetsFromConfig(
  config: Record<string, any> | undefined,
  catalogProviders: ProviderPreset[],
  current?: CurrentProviderSelection,
): ProviderPreset[] {
  const knownIds = new Set(catalogProviders.map((provider) => provider.id));
  const result = new Map<string, ProviderPreset>();

  for (const [key, raw] of Object.entries(asRecord(config?.providers))) {
    if (knownIds.has(key)) continue;
    const entry = asRecord(raw);
    if (!configuredProviderBaseUrl(entry)) continue;
    const id = normalizeCustomProviderId(key);
    if (!id || knownIds.has(id)) continue;
    result.set(id, customProviderPreset(id, entry, current));
  }

  const legacyProviders = Array.isArray(config?.custom_providers)
    ? config.custom_providers
    : [];
  for (const raw of legacyProviders) {
    const entry = asRecord(raw);
    if (!configuredProviderBaseUrl(entry)) continue;
    const id = normalizeCustomProviderId(entry.provider_key ?? entry.name);
    if (!id || knownIds.has(id) || result.has(id)) continue;
    result.set(id, customProviderPreset(id, entry, current));
  }

  return Array.from(result.values());
}

export function resolveSelectedProvider(
  providers: ProviderPreset[],
  selectedProviderId: string,
  currentProviderId: string,
): ProviderPreset | undefined {
  return providers.find((provider) => provider.id === selectedProviderId)
    ?? providers.find((provider) => provider.id === currentProviderId)
    ?? providers[0];
}

function cleanModels(models: ProviderCatalogModel[]): Record<string, Record<string, unknown>> {
  return Object.fromEntries(
    models.map((model) => [
      model.id,
      {
        ...(model.contextWindow ? { context_length: model.contextWindow } : {}),
        ...(model.supportsVision != null ? { supports_vision: model.supportsVision } : {}),
        ...(model.supportsTools != null ? { supports_tools: model.supportsTools } : {}),
        ...(model.supportsReasoning != null ? { supports_reasoning: model.supportsReasoning } : {}),
      },
    ]),
  );
}

function providerConfigKey(config: Record<string, any> | undefined, providerId: string): string | undefined {
  const providers = asRecord(config?.providers);
  if (Object.hasOwn(providers, providerId)) return providerId;
  const bareId = providerId.replace(/^custom:/i, "");
  if (bareId !== providerId && Object.hasOwn(providers, bareId)) return bareId;
  return undefined;
}

function legacyCustomProviderIndex(config: Record<string, any> | undefined, providerId: string): number {
  const providers = Array.isArray(config?.custom_providers) ? config.custom_providers : [];
  return providers.findIndex((raw) => {
    const entry = asRecord(raw);
    return normalizeCustomProviderId(entry.provider_key ?? entry.name) === providerId;
  });
}

export function getProviderEntry(config: Record<string, any> | undefined, providerId: string): Record<string, any> {
  const configKey = providerConfigKey(config, providerId);
  if (configKey) return asRecord(asRecord(config?.providers)[configKey]);
  const legacyIndex = legacyCustomProviderIndex(config, providerId);
  return legacyIndex >= 0 ? asRecord(config?.custom_providers[legacyIndex]) : {};
}

/** Only reuse a top-level credential when the current model belongs to this provider. */
export function getStoredProviderApiKey(config: Record<string, any>, providerId: string): string {
  const entryKey = getProviderEntry(config, providerId).api_key;
  if (typeof entryKey === "string" && entryKey.trim()) return entryKey.trim();
  const model = asRecord(config.model);
  if ((model.provider !== providerId && model.provider !== desktopRuntimeProvider(providerId)) || typeof model.api_key !== "string") return "";
  if (providerId === "stepfun" && !isStepfunPaygUrl(model.base_url)) return "";
  return model.api_key.trim();
}

function isStepfunPaygUrl(url: unknown): boolean {
  return typeof url === "string" && url.trim().replace(/\/+$/, "") === "https://api.stepfun.com/v1";
}

// cn.19 reserves the bare "stepfun" identity for the CLI Step Plan.
export function desktopRuntimeProvider(catalogId: string): string {
  return catalogId === "stepfun" ? "custom:stepfun" : catalogId;
}

export interface CurrentEndpoint {
  provider: string;
  model: string;
  base_url: string;
}

export function needsStepfunPaygRepair(config: Record<string, any> | undefined, current?: CurrentEndpoint): boolean {
  return current?.provider === "stepfun" && Boolean(current.model) &&
    isStepfunPaygUrl(current.base_url) && isStepfunPaygUrl(getProviderEntry(config, "stepfun").base_url);
}

function stepfunPaygProviderUpdate(config: Record<string, any>): Record<string, any> {
  const entry = getProviderEntry(config, "stepfun");
  if (!entry.base_url) return {};
  const expectedEnv = entry.api_key ? undefined : "STEP_API_KEY";
  if (entry.key_env === expectedEnv && !entry.api_key_env) return {};
  const updated = { ...entry };
  bindStepfunPaygKey(updated);
  return { providers: { ...config.providers, stepfun: updated } };
}

export function stepfunPaygRepairUpdate(config: Record<string, any>): Record<string, any> {
  return { ...stepfunPaygProviderUpdate(config), model: { provider: desktopRuntimeProvider("stepfun") } };
}

export function buildPickerDefaultUpdate(
  config: Record<string, any>,
  selection: { provider?: string; model: string },
): Record<string, any> {
  const { provider } = selection;
  const model = { ...asRecord(config.model), provider, default: selection.model };
  if (provider === "stepfun") {
    // The bare CLI identity resolves its URL and subscription key from Core.
    return { model: { ...model, base_url: null, api_key: null } };
  }
  if (provider !== "custom:stepfun" && provider !== "stepfun-step-plan") return { ...config, model };
  const entry = getProviderEntry(config, provider);
  // Dashboard merges model fields. Replace the previous endpoint and credential
  // together when the same model is offered by both billing plans.
  return {
    ...(provider === "custom:stepfun" ? stepfunPaygProviderUpdate(config) : {}),
    model: { ...model, base_url: entry.base_url || null, api_key: entry.api_key || null },
  };
}

function providerKeyForSave(config: Record<string, any>, id: string, entry: Record<string, any>): string {
  if (id === "stepfun" || id === "stepfun-step-plan") return getStoredProviderApiKey(config, id);
  return String(entry.api_key || asRecord(config.model).api_key || "");
}

function bindStepfunPaygKey(entry: Record<string, any>): void {
  delete entry.api_key_env;
  if (entry.api_key) delete entry.key_env;
  else entry.key_env = "STEP_API_KEY";
}

export function maskSecretPreview(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (trimmed.length < 12) return "***";
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

function envPreview(envVars: EnvVarPreviewMap | undefined, key: string | undefined): string | undefined {
  const envKey = key?.trim();
  if (!envKey) return undefined;
  const info = envVars?.[envKey];
  if (!info?.is_set) return undefined;
  const preview = info.redacted_value?.trim();
  return preview || undefined;
}

function isLocalProviderBaseUrl(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === "localhost" ||
      host === "127.0.0.1" ||
      host === "0.0.0.0" ||
      host === "::1" ||
      host === "[::1]" ||
      host.endsWith(".local");
  } catch {
    return false;
  }
}

export function providerApiKeyLabels(provider: ProviderPreset): string[] {
  const labels = [provider.apiKeyLabel, ...(provider.apiKeyAliases ?? [])]
    .map((key) => key.trim())
    .filter(Boolean);
  return Array.from(new Set(labels));
}

export function getProviderCredentialPreview(
  config: Record<string, any> | undefined,
  envVars: EnvVarPreviewMap | undefined,
  provider: ProviderPreset,
): string | undefined {
  const entry = getProviderEntry(config, provider.id);
  for (const key of providerApiKeyLabels(provider)) {
    const previewFromProviderEnv = envPreview(envVars, key);
    if (previewFromProviderEnv) return previewFromProviderEnv;
  }

  const previewFromEntryEnv = envPreview(envVars, String(entry.key_env || ""));
  if (previewFromEntryEnv) return previewFromEntryEnv;

  const rawApiKey = typeof entry.api_key === "string" ? entry.api_key : "";
  return rawApiKey.trim() ? maskSecretPreview(rawApiKey) : undefined;
}

export function providerHasSavedCredentials(
  config: Record<string, any> | undefined,
  providerId: string,
  envVars?: EnvVarPreviewMap,
  provider?: ProviderPreset,
): boolean {
  const entry = getProviderEntry(config, providerId);
  if (provider && providerApiKeyLabels(provider).some((key) => envVars?.[key]?.is_set)) return true;
  const keyEnv = typeof entry.key_env === "string" ? entry.key_env : "";
  if (keyEnv && envVars?.[keyEnv]?.is_set) return true;
  const baseUrl = typeof entry.base_url === "string" ? entry.base_url : provider?.baseUrl ?? "";
  const model = typeof entry.model === "string" ? entry.model : provider?.defaultModel ?? "";
  if (provider?.isCustom && baseUrl && model && isLocalProviderBaseUrl(baseUrl)) return true;
  return Boolean(entry.api_key || entry.key_env);
}

export function buildProviderConfigUpdate(
  config: Record<string, any>,
  preset: ProviderPreset,
  input: ProviderConfigInput,
): Record<string, any> {
  const configWithProvider = buildProviderSettingsUpdate(config, preset, input);
  return buildCurrentModelConfigUpdate(configWithProvider, preset, input);
}

export function buildProviderSettingsUpdate(
  config: Record<string, any>,
  preset: ProviderPreset,
  input: ProviderConfigInput,
): Record<string, any> {
  const providers = asRecord(config.providers);
  const configKey = providerConfigKey(config, preset.id);
  const legacyIndex = configKey ? -1 : legacyCustomProviderIndex(config, preset.id);
  const existingProvider = getProviderEntry(config, preset.id);
  const nextApiKey = input.apiKey.trim() || providerKeyForSave(config, preset.id, existingProvider);
  const baseUrl = input.baseUrl.trim() || preset.baseUrl;
  const model = input.model.trim()
    || (isDirectMiniMaxProvider(preset.id) ? String(existingProvider.model || "") : "")
    || preset.defaultModel;
  const providerEntry: Record<string, any> = {
    ...existingProvider,
    name: preset.name,
    base_url: baseUrl,
    api_mode: preset.apiMode,
    transport: preset.transport,
    model,
    models: isDirectMiniMaxProvider(preset.id)
      ? {
        ...asRecord(existingProvider.models),
        ...Object.fromEntries(Object.entries(cleanModels(preset.models)).map(([id, metadata]) => [
          id, { ...asRecord(asRecord(existingProvider.models)[id]), ...metadata },
        ])),
      }
      : cleanModels(preset.models),
  };

  if (nextApiKey) providerEntry.api_key = nextApiKey;
  else delete providerEntry.api_key;
  if (preset.id === "stepfun") bindStepfunPaygKey(providerEntry);

  if (legacyIndex >= 0) {
    const customProviders = [...config.custom_providers];
    customProviders[legacyIndex] = providerEntry;
    return {
      ...config,
      custom_providers: customProviders,
    };
  }

  return {
    ...config,
    providers: {
      ...providers,
      [configKey ?? preset.id]: providerEntry,
    },
  };
}

export function buildCurrentModelConfigUpdate(
  config: Record<string, any>,
  preset: ProviderPreset,
  input: ProviderConfigInput,
): Record<string, any> {
  const existingProvider = getProviderEntry(config, preset.id);
  const existingModel = asRecord(config.model);
  const nextApiKey = input.apiKey.trim() || providerKeyForSave(config, preset.id, existingProvider);
  const baseUrl = input.baseUrl.trim() || String(existingProvider.base_url || preset.baseUrl);
  const model = input.model.trim() || String(existingProvider.model || preset.defaultModel);

  // The Dashboard merges model subkeys. An env-only selection must clear the previous inline key.
  const modelCredentials: Record<string, unknown> = {};
  if (nextApiKey) modelCredentials.api_key = nextApiKey;
  else if (preset.id === "stepfun" || preset.id === "stepfun-step-plan") modelCredentials.api_key = null;

  return {
    ...config,
    model: {
      ...existingModel,
      provider: desktopRuntimeProvider(preset.id),
      default: model,
      base_url: baseUrl,
      api_mode: preset.apiMode,
      ...modelCredentials,
    },
    // 顶层字段，由后端 _denormalize_config_from_web() 落盘为 model.context_length。
    // 覆盖值绑定「当前模型」语义：切到新模型时用户没填即写回 0，自动重置旧覆盖，
    // 避免把上一个模型的窗口串到新模型。
    model_context_length: parseContextWindowInput(input.contextWindow),
  };
}

/**
 * 「保存配置」是否应顺带把该服务商提升为默认主模型。
 *
 * 首次运行时配置页还没有任何可用模型（/api/model/info 返回空 provider /
 * model），用户点「保存配置」的直觉就是"让工作台用上这个模型"。此时把顶层
 * model.* 一起落盘，工作台/新会话才会用新模型，而不是继续显示旧的（甚至已
 * 失效的）默认模型。已有默认模型时保持原语义：保存配置只写 providers.<id>，
 * 不切换主模型。
 *
 * modelInfo 未加载（undefined/null）时保守返回 false，避免在信息未就绪时
 * 误把正在编辑的服务商提升为默认。
 */
export function shouldPromoteProviderOnSave(
  modelInfo: { model?: string | null; provider?: string | null } | null | undefined,
): boolean {
  if (!modelInfo) return false;
  return !modelInfo.model?.trim() || !modelInfo.provider?.trim();
}

/**
 * 「保存配置」是否需要一并更新顶层默认主模型（model.*）。
 *
 * 两种情况需要：
 * 1. 当前选中的服务商就是默认主模型的服务商（provider id 相同，无论用户是否
 *    改了模型/Base URL）：编辑当前默认服务商后点「保存配置」，默认主模型必须
 *    跟着更新——否则 config.model 与 providers.<id> 脱节，UI 上「已是当前模
 *    型」会翻回「设为当前模型」，工作台默认模型仍是旧的（甚至已失效的）。
 * 2. 首次运行还没有默认模型（shouldPromoteProviderOnSave）。
 *
 * modelInfo 未加载时，靠 currentProviderId 是否命中来判断；两者都为空时保守
 * 返回 false，避免在信息未就绪时误改默认主模型。
 */
export function shouldUpdateDefaultModelOnSave(params: {
  currentProviderId: string;
  selectedProviderId: string;
  modelInfo?: { model?: string | null; provider?: string | null } | null;
}): boolean {
  if (shouldPromoteProviderOnSave(params.modelInfo)) return true;
  return Boolean(
    params.selectedProviderId &&
      params.currentProviderId &&
      params.currentProviderId === params.selectedProviderId,
  );
}

export function modelLifecycleNotice(providerId: string, model: string): string | undefined {
  if (providerId === "xiaomi" || providerId === "xiaomi-token-plan") {
    if (model === "mimo-v2.5-pro") return "小米已下线这个型号，请换用 MiMo V2.6 Pro。";
    if (model === "mimo-v2.5") return "小米已下线这个型号，请换用 MiMo V2.6 Flash。";
  }
  if (providerId !== "gemini") return;
  if (model === "gemini-2.5-pro" || model === "gemini-2.5-flash") {
    const replacement = model === "gemini-2.5-pro" ? "gemini-3.8-flash" : "gemini-3.5-flash-lite";
    return `Google 已弃用这个型号，2026 年 12 月 1 日起，使用它的请求会自动转到 ${replacement}。`;
  }
  if (model === "gemini-3.5-flash") return "Google 已把这个型号的请求自动转到 gemini-3.6-flash。";
}

export function mergeProviderCatalog(base: ProviderCatalog, remote: ProviderCatalog): ProviderCatalog {
  // 旧网站目录仍可更新推广信息，不能把新版客户端的内置型号换回旧清单。
  const datedVersion = /^\d{4}\.\d{2}\.\d{2}\.\d+$/;
  const versionsKnown = datedVersion.test(base.version) && datedVersion.test(remote.version);
  const olderModels = versionsKnown && remote.version.localeCompare(base.version, "en", { numeric: true }) < 0;
  const byId = new Map(base.providers.map((provider) => [provider.id, provider]));
  for (const provider of remote.providers) {
    const builtin = byId.get(provider.id);
    // Security guard: a compromised/hijacked catalog response must not be able
    // to redirect an already-configured provider's traffic (and its API key)
    // to a different endpoint. Remote entries may update copy, promotion,
    // models and links for built-in providers, but never their wire settings.
    // Brand-new providers keep their own settings — the user still has to
    // opt in by configuring a key for them.
    byId.set(provider.id, builtin
      ? {
        ...provider,
        ...(olderModels ? { models: builtin.models, defaultModel: builtin.defaultModel } : {}),
        baseUrl: builtin.baseUrl,
        ...(isCodingPlanProvider(builtin.id) ? { supportsModelListing: builtin.supportsModelListing } : {}),
        apiMode: builtin.apiMode,
        transport: builtin.transport,
        apiKeyLabel: builtin.apiKeyLabel,
      }
      : provider);
  }
  return {
    version: remote.version || base.version,
    providers: Array.from(byId.values()).map((provider) => {
      if (versionsKnown || provider.isCustom) return provider;
      const ids = currentTextModelChoices(provider.id, provider.models.map((model) => model.id));
      if (!isDirectMiniMaxProvider(provider.id)
        && ids.length === provider.models.length
        && ids.every((id, index) => id === provider.models[index]?.id)) return provider;
      const models = ids.map((id) => provider.models.find((model) => model.id === id)
        ?? base.providers.find((entry) => entry.id === provider.id)?.models.find((model) => model.id === id)
        ?? { id });
      return {
        ...provider,
        defaultModel: isDirectMiniMaxProvider(provider.id)
          ? MINIMAX_TEXT_MODELS[0]
          : ids.includes(provider.defaultModel) ? provider.defaultModel : ids[0] ?? "",
        models,
      };
    }),
  };
}

const PROMOTION_BADGES = new Set(["partner", "prime"]);

function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

function normalizeRemotePromotion(promotion: unknown): ProviderPromotion | undefined {
  if (!promotion || typeof promotion !== "object" || Array.isArray(promotion)) return undefined;
  const record = promotion as Record<string, unknown>;
  if (!isHttpsUrl(record.url)) return undefined;
  const badge = typeof record.badge === "string" && PROMOTION_BADGES.has(record.badge)
    ? record.badge as ProviderPromotion["badge"]
    : undefined;
  return {
    url: record.url,
    ...(badge ? { badge } : {}),
  };
}

function normalizeRemoteProvider(provider: Partial<ProviderPreset> | undefined): ProviderPreset | null {
  if (!provider?.id || !provider.name || !provider.baseUrl || !provider.defaultModel) {
    return null;
  }
  const apiMode: ProviderApiMode =
    provider.apiMode === "anthropic_messages" || provider.apiMode === "codex_responses"
      ? provider.apiMode
      : "chat_completions";
  const transport: ProviderTransport =
    provider.transport === "anthropic_messages" || provider.transport === "codex_responses"
      ? provider.transport
      : "openai_chat";
  const models = Array.isArray(provider.models) && provider.models.length > 0
    ? provider.models.filter((model): model is ProviderCatalogModel => Boolean(model?.id))
    : [{ id: provider.defaultModel }];
  const apiKeyAliases = Array.isArray(provider.apiKeyAliases)
    ? Array.from(new Set(
      provider.apiKeyAliases
        .filter((key): key is string => typeof key === "string")
        .map((key) => key.trim())
        .filter(Boolean),
    ))
    : [];

  const promotion = normalizeRemotePromotion(provider.promotion);

  return {
    id: provider.id,
    name: provider.name,
    vendor: provider.vendor || provider.name,
    region: provider.region === "global" ? "global" : "cn",
    baseUrl: provider.baseUrl,
    apiMode,
    transport,
    apiKeyLabel: provider.apiKeyLabel || "API Key",
    ...(apiKeyAliases.length > 0 ? { apiKeyAliases } : {}),
    docsUrl: provider.docsUrl,
    ...(isHttpsUrl(provider.websiteUrl) ? { websiteUrl: provider.websiteUrl } : {}),
    ...(typeof provider.icon === "string" && provider.icon.trim() ? { icon: provider.icon.trim() } : {}),
    ...(promotion ? { promotion } : {}),
    defaultModel: provider.defaultModel,
    models,
    supportsModelListing: typeof provider.supportsModelListing === "boolean" ? provider.supportsModelListing : undefined,
  };
}

export async function fetchRemoteProviderCatalog(url: string): Promise<ProviderCatalog> {
  const data = await fetchExternalJSON<Partial<ProviderCatalog>>(url, {
    headers: { Accept: "application/json" },
  });
  if (!data || !Array.isArray(data.providers)) {
    throw new Error("Provider catalog response is invalid.");
  }
  return {
    version: typeof data.version === "string" ? data.version : "remote",
    providers: data.providers
      .map((provider) => normalizeRemoteProvider(provider as Partial<ProviderPreset>))
      .filter((provider): provider is ProviderPreset => Boolean(provider)),
  };
}
