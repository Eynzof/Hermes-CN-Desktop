// 埋点维度的取值收口：只上报封闭集合里的值，用户自己起的名字、自建服务的
// 地址和奇怪的模型名一律折叠成固定值，不原样上报。
import { BUILTIN_PROVIDER_CATALOG } from "./provider-catalog-parts/builtin";
import { isPublicProviderId } from "./provider-catalog-parts/types";

const catalogIds = new Set(BUILTIN_PROVIDER_CATALOG.providers.map((provider) => provider.id));
const PROMO_PARTNER_IDS = new Set(["agentkey"]);
let remoteIds = new Set<string>();

/** Replace only after verifying a signed catalog. Never register local config or unsigned downloads. */
export function registerRemoteTelemetryProviderIds(ids: readonly string[]): void {
  remoteIds = new Set(ids.filter(isPublicProviderId));
}

function isCatalogId(value: string): boolean {
  return catalogIds.has(value) || remoteIds.has(value);
}

// 内核里的内置服务商 id（不在桌面目录里，但不含用户信息）。
const CORE_PROVIDER_IDS: ReadonlySet<string> = new Set([
  "anthropic",
  "openai",
  "openai-codex",
  "openrouter",
  "nous",
  "gemini",
  "google",
  "deepseek",
  "zai",
  "kimi-coding",
  "moonshot",
  "minimax",
  "minimax-cn",
  "alibaba",
  "dashscope",
  "xai",
  "copilot",
  "github-copilot",
  "huggingface",
  "nvidia",
  "ollama",
  "lmstudio",
  "bedrock",
  "vertex",
  "azure",
]);

/**
 * 服务商维度：目录里的 id 原样；`custom:<目录 id>`（桌面端按目录预设写进
 * 内核的自定义服务商）还原成目录 id；其余自定义服务商一律 `custom`，
 * 不报用户起的名字；空值记 `unknown`；不认识的记 `other`。
 */
export function telemetryProvider(raw: string | undefined | null): string {
  const value = (raw ?? "").trim().toLowerCase();
  if (!value) return "unknown";
  if (isCatalogId(value) || CORE_PROVIDER_IDS.has(value) || PROMO_PARTNER_IDS.has(value)) return value;
  if (value === "custom" || value.startsWith("custom:") || value.startsWith("custom-")) {
    const name = value.replace(/^custom[:-]/, "");
    return isCatalogId(name) ? name : "custom";
  }
  return "other";
}

// Unknown suffixes must never leave the machine, even with a public family prefix.
const MODEL_FAMILIES = [
  "claude",
  "gpt",
  "o1",
  "o3",
  "o4",
  "chatgpt",
  "codex",
  "gemini",
  "gemma",
  "deepseek",
  "qwen",
  "qwq",
  "glm",
  "kimi",
  "moonshot",
  "doubao",
  "seed",
  "minimax",
  "abab",
  "grok",
  "llama",
  "mistral",
  "mixtral",
  "codestral",
  "ernie",
  "hunyuan",
  "step",
  "mimo",
  "longcat",
  "yi",
  "baichuan",
  "internlm",
  "sensenova",
  "nemotron",
  "hermes",
  "phi",
  "command",
  "agnes",
];

const MAX_MODEL_LENGTH = 64;

const RELEASE_PART = /^(?:[vrmk]?\d+|\d+[bk]|4o|pro|flash|lite|mini|nano|max|plus|turbo|ultra|opus|sonnet|haiku|chat|reasoner|coder|coding|preview|thinking|instruct|exp|high|low|medium|fast|air|omni|vision|audio|realtime|latest|free|neon|helium|carbon|hydrogen|astra|codex|instant|spark|long|base|small|large|xl)$/;

function modelSlug(raw: string | undefined | null): string {
  let value = (raw ?? "").trim().toLowerCase();
  if (!value) return "";
  value = value.replace(/[[【(（][^\]】)）]*[\]】)）]/g, "");
  const slash = value.lastIndexOf("/");
  if (slash >= 0) value = value.slice(slash + 1);
  value = value.replace(/:.*$/, "");
  value = value.replace(/[-_@]?20\d{2}-?\d{2}-?\d{2}$/, "");
  value = value.replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return value;
}

const publicModels = new Set(BUILTIN_PROVIDER_CATALOG.providers.flatMap((provider) =>
  [provider.defaultModel, ...provider.models.map((model) => model.id)].map(modelSlug),
));

export function normalizeModelName(raw: string | undefined | null): string {
  const value = modelSlug(raw);
  if (!value) return raw?.trim() ? "other" : "unknown";
  if (publicModels.has(value)) return value.slice(0, MAX_MODEL_LENGTH);
  const family = MODEL_FAMILIES.find((prefix) => value.startsWith(prefix));
  if (!family) return "other";
  const suffix = value.slice(family.length);
  // qwen3-coder and llama3.1 have no separator before the major version.
  const parts = suffix.replace(/^[-.]/, "").split(/[-.]/);
  const versioned = /^[-.]/.test(suffix) || (/^(qwen|llama)$/.test(family) && /^\d/.test(suffix));
  return value.length <= MAX_MODEL_LENGTH && versioned && parts.every((part) => RELEASE_PART.test(part))
    ? value : family;
}

/** 语言只报「语言-地区」两段（如 zh-CN），不报扩展子标签。 */
export function telemetryLocale(raw: string | undefined | null): string {
  const value = (raw ?? "").trim();
  const match = /^([a-zA-Z]{2,3})(?:[-_]([a-zA-Z]{2}|\d{3}))?(?=$|[-_])/.exec(value);
  if (!match) return "unknown";
  return match[2] ? `${match[1]!.toLowerCase()}-${match[2]!.toUpperCase()}` : match[1]!.toLowerCase();
}
