export type ProviderTransport = "openai_chat" | "anthropic_messages" | "codex_responses";
export type ProviderApiMode = "chat_completions" | "anthropic_messages" | "codex_responses";
export type ProviderGroup = "official" | "plan" | "relay";

export interface ProviderModelNotice {
  level: "info" | "warning" | "deprecated";
  message: string;
  replacementModelId?: string;
}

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
  /** Badge on the preset card: partner = star, prime = heart, recommended = recommended. */
  badge?: "partner" | "prime" | "recommended";
  ctaLabel?: string;
  tagline?: string;
  expiresAt?: string;
}

export interface ProviderPreset {
  id: string;
  name: string;
  vendor: string;
  region: "cn" | "global";
  group?: ProviderGroup;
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
  /** Optional remote icon URL restricted to https://desktop.hermesagent.org.cn/assets/... */
  iconUrl?: string;
  promotion?: ProviderPromotion | null;
  deprecationNotice?: string | null;
  defaultModel: string;
  models: ProviderCatalogModel[];
  supportsModelListing?: boolean;
  /** True when this preset was added by the user at runtime (custom OpenAI-compat entry). */
  isCustom?: boolean;
}

export interface ProviderCatalog {
  version: string;
  providers: ProviderPreset[];
  featuredOrder?: string[];
  hiddenProviderIds?: string[];
  modelNotices?: Record<string, Record<string, ProviderModelNotice>>;
}

export interface CurrentProviderSelection {
  provider?: string;
  model?: string;
}

export type EnvVarPreviewMap = Record<string, {
  is_set?: boolean;
  redacted_value?: string | null;
}>;

export interface ProviderConfigInput {
  apiKey: string;
  /** A resolved .env reference. null explicitly clears the provider's credential. */
  keyEnv?: string | null;
  baseUrl: string;
  model: string;
  // 用户手填的上下文窗口覆盖（token）。空串 / "0" / 非法值 = 自动探测。
  // 仅在「设为当前模型」路径落盘为顶层 model_context_length 字段。
  contextWindow?: string;
}

export interface CurrentEndpoint {
  provider: string;
  model: string;
  base_url: string;
}

/** 智谱 / Z.AI GLM 编程套餐：模型列表按账号从套餐端点 /models 读取。 */
export const CODING_PLAN_PROVIDER_IDS: ReadonlySet<string> = new Set(["zai-coding-cn", "zai-coding-global"]);

export function isCodingPlanProvider(id: string | undefined): boolean {
  return Boolean(id && CODING_PLAN_PROVIDER_IDS.has(id));
}

const RESERVED_PROVIDER_IDS = new Set(["auto", "default", "custom", "unknown", "other"]);

export function isPublicProviderId(id: unknown): id is string {
  return typeof id === "string" && /^[a-z0-9][a-z0-9._-]{1,47}$/.test(id) && !RESERVED_PROVIDER_IDS.has(id);
}
