import { asRecord, normalizeCustomProviderId } from "./provider-catalog-parts/config-updates";
import type { ProviderApiMode, ProviderPreset } from "./provider-catalog-parts/types";

export type {
  CurrentEndpoint,
  CurrentProviderSelection,
  EnvVarPreviewMap,
  ProviderApiMode,
  ProviderCatalog,
  ProviderCatalogModel,
  ProviderConfigInput,
  ProviderGroup,
  ProviderModelNotice,
  ProviderPreset,
  ProviderPromotion,
  ProviderTransport,
} from "./provider-catalog-parts/types";

export {
  buildCurrentModelConfigUpdate,
  buildPickerDefaultUpdate,
  buildProviderConfigUpdate,
  buildProviderSettingsUpdate,
  configuredProviderBaseUrl,
  customProviderPresetsFromConfig,
  desktopRuntimeProvider,
  getProviderCredentialPreview,
  getProviderEntry,
  getStoredProviderApiKey,
  maskSecretPreview,
  modelLifecycleNotice,
  needsStepfunPaygRepair,
  parseContextWindowInput,
  providerApiKeyLabels,
  providerHasSavedConfigEntry,
  providerHasSavedCredentials,
  resolveSelectedProvider,
  shouldPromoteProviderOnSave,
  shouldUpdateDefaultModelOnSave,
  stepfunPaygRepairUpdate,
} from "./provider-catalog-parts/config-updates";

export {
  CODING_PLAN_PROVIDER_IDS,
  isCodingPlanProvider,
} from "./provider-catalog-parts/types";

export {
  fetchRemoteProviderCatalog,
  isPromotionActive,
  mergeProviderCatalog,
  normalizeRemoteProviderCatalogPayload,
  type MergeProviderCatalogOptions,
} from "./provider-catalog-parts/remote";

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
export function sortProvidersForCnEdition(
  providers: ProviderPreset[],
  featuredOrder?: readonly string[],
): ProviderPreset[] {
  const featured =
    featuredOrder && featuredOrder.length > 0
      ? Object.fromEntries(featuredOrder.map((id, index) => [id, index]))
      : TOP5_INDEX;
  return [...providers].sort((a, b) => {
    const aTop = featured[a.id];
    const bTop = featured[b.id];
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
  featuredOrder?: readonly string[],
): ProviderPreset[] {
  const fallback = sortProvidersForCnEdition(providers, featuredOrder);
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

export { BUILTIN_PROVIDER_CATALOG, BUILTIN_PROVIDER_CATALOG_VERSION } from "./provider-catalog-parts/builtin";

/**
 * 官方文档写明「所有套餐均支持」的型号（2026-12-03：docs.bigmodel.cn/cn/coding-plan/overview、
 * docs.z.ai/devpack/overview）。厂商 /models 可能晚于新型号上线，刷新结果里缺了也照样列出。
 */
export const GLM_CODING_PLAN_INCLUDED_MODELS: readonly string[] = ["glm-5.4", "glm-5.3", "glm-5.3-flash"];
