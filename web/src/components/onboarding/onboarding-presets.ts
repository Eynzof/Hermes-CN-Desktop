import {
  BUILTIN_PROVIDER_CATALOG,
  type ProviderPreset,
} from "@/lib/provider-catalog";

export interface OnboardingDirectProviderItem {
  id: string;
  shortName: string;
  platformName: string;
  signupUrl: string;
  recommendedModelTag: string;
}

export interface OnboardingCodingPlanItem {
  id: string;
  label: string;
  vendor: string;
  signupUrl: string;
  platformName: string;
}

export interface OnboardingLocalPreset {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  hint: string;
}

/** 5 mainstream domestic direct-connect providers featured in Step 2. */
export const ONBOARDING_DIRECT_PROVIDERS: readonly OnboardingDirectProviderItem[] = [
  {
    id: "deepseek",
    shortName: "DeepSeek",
    platformName: "DeepSeek 开放平台",
    signupUrl: "https://platform.deepseek.com",
    recommendedModelTag: "速度快 · 适合日常与工具调用",
  },
  {
    id: "alibaba",
    shortName: "通义千问",
    platformName: "阿里云百炼",
    signupUrl: "https://bailian.console.aliyun.com",
    recommendedModelTag: "全能均衡 · 代码与中文理解出色",
  },
  {
    id: "zai",
    shortName: "智谱 GLM",
    platformName: "智谱开放平台",
    signupUrl: "https://open.bigmodel.cn",
    recommendedModelTag: "中文任务强 · 适合办公与分析",
  },
  {
    id: "kimi-for-coding",
    shortName: "Kimi",
    platformName: "Kimi 开放平台",
    signupUrl: "https://platform.moonshot.cn",
    recommendedModelTag: "长文档阅读与写作体验流畅",
  },
  {
    id: "volcengine-ark",
    shortName: "豆包",
    platformName: "火山方舟",
    signupUrl: "https://console.volcengine.com/ark",
    recommendedModelTag: "响应迅捷 · 支持图文多模态",
  },
];

/** 3 domestic Coding Plan presets featured in Step 2 subscription path. */
export const ONBOARDING_CODING_PLANS: readonly OnboardingCodingPlanItem[] = [
  {
    id: "alibaba-coding-cn",
    label: "通义百炼 Coding Plan",
    vendor: "阿里云百炼",
    signupUrl: "https://bailian.console.aliyun.com",
    platformName: "阿里云百炼",
  },
  {
    id: "zai-coding-cn",
    label: "智谱 GLM Coding Plan",
    vendor: "智谱 AI",
    signupUrl: "https://open.bigmodel.cn",
    platformName: "智谱开放平台",
  },
  {
    id: "volcengine-ark-coding",
    label: "火山方舟 Coding Plan",
    vendor: "火山引擎",
    signupUrl: "https://www.volcengine.com/activity/codingplan",
    platformName: "火山方舟",
  },
];

/** Local self-hosted model presets for Step 2 privacy path. */
export const ONBOARDING_LOCAL_PRESETS: readonly OnboardingLocalPreset[] = [
  {
    id: "ollama",
    name: "Ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "qwen2.5-coder:7b",
    hint: "建议在启动参数或 Modelfile 中将上下文长度设为 65536，本机服务通常无需 API Key。",
  },
  {
    id: "lm-studio",
    name: "LM Studio",
    baseUrl: "http://127.0.0.1:1234/v1",
    model: "local-model",
    hint: "在 Developer / Local Server 中将 Context Length 设为 65536 以上后点击 Start Server。",
  },
  {
    id: "vllm",
    name: "vLLM",
    baseUrl: "http://127.0.0.1:8000/v1",
    model: "Qwen/Qwen2.5-Coder-7B-Instruct",
    hint: "启动 OpenAI 兼容服务时建议加上 --max-model-len 64k。",
  },
  {
    id: "llama-cpp",
    name: "llama.cpp",
    baseUrl: "http://127.0.0.1:8080/v1",
    model: "local-model",
    hint: "启动 llama-server 时建议加上 --ctx-size 65536。",
  },
];

export const IM_PLATFORM_PILLS = [
  { id: "feishu", label: "飞书", tone: "info" },
  { id: "weixin", label: "微信", tone: "ok" },
  { id: "wecom", label: "企业微信", tone: "info" },
  { id: "dingtalk", label: "钉钉", tone: "info" },
  { id: "qq", label: "QQ", tone: "info" },
] as const;

const MODEL_DISPLAY_LABELS: Record<string, string> = {
  "deepseek-flash": "DeepSeek Flash",
  "deepseek-v4-flash": "DeepSeek V4 Flash",
  "deepseek-v4-pro": "DeepSeek Pro",
  "qwen4-max": "Qwen4 Max",
  "qwen4-35b-a3b": "Qwen4 35B-A3B",
  "qwen3.8-max": "Qwen 3.8 Max",
  "qwen3.8-flash": "Qwen 3.8 Flash",
  "qwen3-coder-plus": "Qwen3 Coder Plus",
  "qwen3.7-max": "Qwen 3.7 Max",
  "qwen3.7-plus": "Qwen 3.7 Plus",
  "qwen3.6-plus": "Qwen 3.6 Plus",
  "qwen3.5-plus": "Qwen 3.5 Plus",
  "glm-5.4": "GLM 5.4",
  "glm-5.3": "GLM 5.3",
  "glm-5.3-flash": "GLM 5.3 Flash",
  "glm-5.2": "GLM 5.2",
  "glm-5.1": "GLM 5.1",
  "kimi-k3.2-flash": "Kimi K3.2 Flash",
  "kimi-k3.1-pro": "Kimi K3.1 Pro",
  "kimi-k3.1-pro-highspeed": "Kimi K3.1 Pro Highspeed",
  "kimi-k3": "Kimi K3",
  "kimi-k2.7-code": "Kimi K2.7 Code",
  "ark-code-latest": "方舟 Coding 自动推荐",
  "doubao-seed-2-2-turbo-261215": "豆包 Seed 2.2 Turbo",
  "doubao-seed-2-1-pro-260915": "豆包 Seed 2.1 Pro",
  "doubao-seed-2-1-lite-260915": "豆包 Seed 2.1 Lite",
  "doubao-seed-2-0-lite-260428": "豆包 Seed 2.0 Lite",
  "doubao-seed-2-0-pro-260215": "豆包 Seed 2.0 Pro",
};

export function findCatalogProvider(
  providers: readonly ProviderPreset[] | undefined,
  id: string,
): ProviderPreset | undefined {
  const source = providers?.length ? providers : BUILTIN_PROVIDER_CATALOG.providers;
  return source.find((item) => item.id === id)
    ?? BUILTIN_PROVIDER_CATALOG.providers.find((item) => item.id === id);
}

export function isCatalogModelAvailable(
  providers: readonly ProviderPreset[] | undefined,
  providerId: string,
  modelId: string,
): boolean {
  const trimmedModel = modelId.trim();
  if (!providerId.trim() || !trimmedModel) return false;
  const preset = findCatalogProvider(providers, providerId);
  return Boolean(preset?.models.some((item) => item.id === trimmedModel));
}

export function formatFriendlyModelLabel(modelId: string, explicitLabel?: string): string {
  if (explicitLabel?.trim()) return explicitLabel.trim();
  return MODEL_DISPLAY_LABELS[modelId] ?? modelId;
}

export function isWritableEnvKey(key: string): boolean {
  return /^[A-Z][A-Z0-9_]*$/.test(key.trim());
}

export function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function resolveOnboardingPresetPath(
  providerId: string,
): "direct" | "subscription" | null {
  if (ONBOARDING_DIRECT_PROVIDERS.some((p) => p.id === providerId)) return "direct";
  if (ONBOARDING_CODING_PLANS.some((p) => p.id === providerId)) return "subscription";
  return null;
}
