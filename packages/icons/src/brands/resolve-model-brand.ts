import type {
  ImPlatformBrandId,
  ImPlatformInput,
  KnownModelBrandId,
  ModelBrandId,
  ModelBrandResolveInput,
} from "./types";

export const IM_BRAND_LABELS: Record<ImPlatformBrandId, string> = {
  feishu: "飞书",
  weixin: "微信",
  wecom: "企业微信",
  dingtalk: "钉钉",
  qq: "QQ",
  telegram: "Telegram",
  discord: "Discord",
  slack: "Slack",
};

export const MODEL_BRAND_LABELS: Record<ModelBrandId, string> = {
  claude: "Claude",
  gemini: "Gemini",
  openai: "OpenAI",
  deepseek: "DeepSeek",
  qwen: "通义千问",
  grok: "Grok",
  glm: "智谱 GLM",
  kimi: "Kimi",
  minimax: "MiniMax",
  doubao: "豆包",
  meta: "Meta Llama",
  mistral: "Mistral",
  local: "本机部署",
  unknown: "AI 模型",
};

const IM_PLATFORM_ALIASES: Record<string, ImPlatformBrandId> = {
  feishu: "feishu",
  lark: "feishu",
  "feishu-bot": "feishu",
  weixin: "weixin",
  wechat: "weixin",
  wx: "weixin",
  wecom: "wecom",
  "wechat-work": "wecom",
  wework: "wecom",
  qiwei: "wecom",
  dingtalk: "dingtalk",
  dingding: "dingtalk",
  qq: "qq",
  qqbot: "qq",
  "qq-bot": "qq",
  tencentqq: "qq",
  telegram: "telegram",
  tg: "telegram",
  discord: "discord",
  slack: "slack",
};

export function resolveImPlatform(
  platform: ImPlatformInput | null | undefined,
): ImPlatformBrandId | null {
  if (!platform) return null;
  const normalized = platform.trim().toLowerCase().replace(/^im[:/_-]/, "");
  return IM_PLATFORM_ALIASES[normalized] ?? null;
}

interface BrandRule {
  brand: KnownModelBrandId;
  pattern: RegExp;
}

/**
 * Model-ID family rules ordered from most specific to broader family aliases.
 * Care is taken to avoid false positives:
 * - "ollama" and "llama.cpp" are excluded from the Meta/Llama rule.
 * - OpenAI "o1"/"o3"/"o4" require token boundaries so arbitrary digits don't match.
 */
const MODEL_FAMILY_RULES: readonly BrandRule[] = [
  {
    brand: "claude",
    pattern: /(?:^|[^a-z0-9])(?:claude|anthropic)(?:$|[^a-z])|\bclaude\b|\banthropic\b/,
  },
  {
    brand: "deepseek",
    pattern: /deepseek|deep-seek/,
  },
  {
    brand: "qwen",
    pattern: /qwen|tongyi|dashscope|bailian|(?:^|[^a-z0-9])q[wv]q(?:$|[^a-z])|千问|通义/,
  },
  {
    brand: "gemini",
    pattern: /gemini|gemma|(?:^|[^a-z0-9])google\/(?:gemini|gemma|palm|imagen|veo)/,
  },
  {
    brand: "grok",
    pattern: /(?:^|[^a-z0-9])(?:grok|x-ai|xai)(?:$|[^a-z])/,
  },
  {
    brand: "glm",
    pattern: /(?:^|[^a-z0-9])(?:chat)?glm(?:$|[^a-z])|codegeex|cogview|cogvideo|zhipu|bigmodel|智谱/,
  },
  {
    brand: "kimi",
    pattern: /(?:^|[^a-z0-9])(?:kimi|moonshot)(?:$|[^a-z])/,
  },
  {
    brand: "minimax",
    pattern: /minimax|(?:^|[^a-z0-9])abab\d/,
  },
  {
    brand: "doubao",
    pattern: /doubao|skylark|volcengine|bytedance[-_/]?seed|豆包/,
  },
  {
    brand: "mistral",
    pattern: /mistral|mixtral|codestral|pixtral|ministral|devstral|magistral|mathstral|voxtral/,
  },
  {
    brand: "openai",
    pattern:
      /(?:^|[^a-z0-9])(?:openai|chatgpt|gpt|codex|dall-e|whisper)(?:$|[^a-z])|(?:^|[/:_\-\s])o[134](?:$|[.\-_/:]|-?(?:mini|pro|preview|high|low|medium|turbo|deep-research))/,
  },
  {
    brand: "meta",
    pattern:
      /(?:^|[^a-z0-9])(?:meta-llama|codellama|code-llama|llama(?![.\-_ ]?cpp\b))(?:$|[^a-z])|(?:^|[/:_\-])meta\/llama/,
  },
];

const LOCAL_MODEL_PATTERN =
  /(?:^|[^a-z0-9])(?:ollama|lm[-_ ]?studio|vllm|llama[.\-_ ]?cpp|llamacpp|llama-server|sglang|localai|local[-_ ]?llm|mlx[-_ ]?lm)(?:$|[^a-z])/;

const PROVIDER_BRAND_RULES: readonly BrandRule[] = [
  { brand: "claude", pattern: /(?:^|[^a-z0-9])(?:anthropic|claude)(?:$|[^a-z0-9])/ },
  { brand: "gemini", pattern: /(?:^|[^a-z0-9])(?:gemini|google|google-ai|vertex|vertexai|aistudio)(?:$|[^a-z0-9])/ },
  { brand: "openai", pattern: /(?:^|[^a-z0-9])(?:openai|chatgpt|openai-codex)(?:$|[^a-z0-9])/ },
  { brand: "deepseek", pattern: /deepseek/ },
  {
    brand: "qwen",
    pattern:
      /(?:^|[^a-z0-9])(?:qwen|dashscope|bailian|alibaba|alibaba-coding-cn|aliyun|tongyi)(?:$|[^a-z0-9])|阿里云|百炼|通义/,
  },
  { brand: "grok", pattern: /(?:^|[^a-z0-9])(?:xai|x-ai|grok)(?:$|[^a-z0-9])/ },
  {
    brand: "glm",
    pattern: /(?:^|[^a-z0-9])(?:zhipu|zhipuai|glm|chatglm|bigmodel|zai|z-ai|zai-coding-cn|zai-coding-global)(?:$|[^a-z0-9])|智谱/,
  },
  {
    brand: "kimi",
    pattern: /(?:^|[^a-z0-9])(?:kimi|moonshot|kimi-for-coding|kimi-coding|kimi-coding-cn)(?:$|[^a-z0-9])|月之暗面/,
  },
  { brand: "minimax", pattern: /(?:^|[^a-z0-9])(?:minimax|minimax-cn|minimaxi)(?:$|[^a-z0-9])/ },
  {
    brand: "doubao",
    pattern: /(?:^|[^a-z0-9])(?:doubao|volcengine|volcengine-ark|volcengine-ark-coding|ark|bytedance)(?:$|[^a-z0-9])|火山引擎|豆包/,
  },
  { brand: "meta", pattern: /(?:^|[^a-z0-9])(?:meta|meta-llama)(?:$|[^a-z0-9])/ },
  { brand: "mistral", pattern: /(?:^|[^a-z0-9])(?:mistral|mistralai)(?:$|[^a-z0-9])/ },
  {
    brand: "local",
    pattern:
      /(?:^|[^a-z0-9])(?:local|ollama|lmstudio|lm-studio|vllm|llamacpp|llama-cpp|llama\.cpp|llama-server|sglang|mlx|localai|kobold|tabbyapi|jan|foundry-local)(?:$|[^a-z0-9])|本地|本机/,
  },
];

const HOST_BRAND_RULES: readonly { brand: KnownModelBrandId; test: (host: string) => boolean }[] = [
  { brand: "claude", test: (h) => h === "anthropic.com" || h.endsWith(".anthropic.com") },
  {
    brand: "gemini",
    test: (h) =>
      h === "generativelanguage.googleapis.com" ||
      h.endsWith(".aiplatform.googleapis.com") ||
      h === "aiplatform.googleapis.com",
  },
  { brand: "openai", test: (h) => h === "api.openai.com" || h.endsWith(".openai.com") },
  { brand: "deepseek", test: (h) => h === "deepseek.com" || h.endsWith(".deepseek.com") },
  {
    brand: "qwen",
    test: (h) =>
      h.includes("dashscope") ||
      h.endsWith(".aliyuncs.com") ||
      h === "aliyuncs.com",
  },
  { brand: "grok", test: (h) => h === "api.x.ai" || h.endsWith(".x.ai") },
  {
    brand: "glm",
    test: (h) =>
      h === "open.bigmodel.cn" ||
      h.endsWith(".bigmodel.cn") ||
      h === "api.z.ai" ||
      h.endsWith(".z.ai"),
  },
  {
    brand: "kimi",
    test: (h) =>
      h === "moonshot.cn" ||
      h.endsWith(".moonshot.cn") ||
      h === "moonshot.ai" ||
      h.endsWith(".moonshot.ai") ||
      h === "api.kimi.com" ||
      h.endsWith(".kimi.com"),
  },
  {
    brand: "minimax",
    test: (h) =>
      h.endsWith(".minimax.chat") ||
      h === "api.minimax.chat" ||
      h.endsWith(".minimaxi.com") ||
      h.endsWith(".minimax.io"),
  },
  {
    brand: "doubao",
    test: (h) => h.endsWith(".volces.com") || h.endsWith(".volcengine.com"),
  },
  { brand: "mistral", test: (h) => h === "mistral.ai" || h.endsWith(".mistral.ai") },
];

function isLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return false;
  if (
    h === "localhost" ||
    h === "0.0.0.0" ||
    h === "::1" ||
    h === "host.docker.internal" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".lan")
  ) {
    return true;
  }
  if (/^127(?:\.\d{1,3}){3}$/.test(h)) return true;
  if (/^10(?:\.\d{1,3}){3}$/.test(h)) return true;
  if (/^192\.168(?:\.\d{1,3}){2}$/.test(h)) return true;
  const m172 = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(h);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

function matchFromBaseUrl(baseUrl: string): KnownModelBrandId | null {
  const trimmed = baseUrl.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed.includes("://") ? trimmed : `http://${trimmed}`);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (isLocalHostname(host)) return "local";
  for (const rule of HOST_BRAND_RULES) {
    if (rule.test(host)) return rule.brand;
  }
  return null;
}

function matchModelFamily(model: string): KnownModelBrandId | null {
  const normalized = model.trim().toLowerCase();
  if (!normalized) return null;

  // Strip optional leading runtime namespace like "ollama/" so "ollama/qwen3:32b"
  // identifies as Qwen while "ollama/my-custom" falls through to local detection.
  const withoutLocalPrefix = normalized.replace(
    /^(?:ollama|lmstudio|lm-studio|vllm|local|llamacpp|llama\.cpp)\//,
    "",
  );
  const candidates =
    withoutLocalPrefix !== normalized
      ? [withoutLocalPrefix, normalized]
      : [normalized];

  for (const text of candidates) {
    for (const rule of MODEL_FAMILY_RULES) {
      if (rule.pattern.test(text)) return rule.brand;
    }
  }

  if (LOCAL_MODEL_PATTERN.test(normalized)) return "local";
  return null;
}

function matchProviderBrand(provider: string): KnownModelBrandId | null {
  const normalized = provider.trim().toLowerCase().replace(/^custom:/, "");
  if (!normalized) return null;
  for (const rule of PROVIDER_BRAND_RULES) {
    if (rule.pattern.test(normalized)) return rule.brand;
  }
  return null;
}

export function resolveModelBrand(input: ModelBrandResolveInput | null | undefined): ModelBrandId;
export function resolveModelBrand(
  model?: string | null,
  provider?: string | null,
  baseUrl?: string | null,
): ModelBrandId;
export function resolveModelBrand(
  first?: ModelBrandResolveInput | string | null,
  second?: string | null,
  third?: string | null,
): ModelBrandId {
  let model: string | null | undefined;
  let provider: string | null | undefined;
  let baseUrl: string | null | undefined;

  if (first !== null && typeof first === "object") {
    model = first.model;
    provider = first.provider;
    baseUrl = first.baseUrl;
  } else {
    model = first;
    provider = second;
    baseUrl = third;
  }

  if (model) {
    const byModel = matchModelFamily(model);
    if (byModel) return byModel;
  }

  if (provider) {
    const byProvider = matchProviderBrand(provider);
    if (byProvider) return byProvider;
  }

  if (baseUrl) {
    const byUrl = matchFromBaseUrl(baseUrl);
    if (byUrl) return byUrl;
  }

  return "unknown";
}
