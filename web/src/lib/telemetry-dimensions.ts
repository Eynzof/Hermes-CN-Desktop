// 埋点维度的取值收口：只上报封闭集合里的值，用户自己起的名字、自建服务的
// 地址和奇怪的模型名一律折叠成固定值，不原样上报。
import { BUILTIN_PROVIDER_CATALOG } from "./provider-catalog";

// 惰性读取：provider-catalog 和本模块之间有循环引用，模块初始化时目录可能还没定义。
let catalogProviderIds: ReadonlySet<string> | null = null;
function catalogIds(): ReadonlySet<string> {
  if (!catalogProviderIds) {
    catalogProviderIds = new Set((BUILTIN_PROVIDER_CATALOG?.providers ?? []).map((provider) => provider.id));
  }
  return catalogProviderIds;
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
  if (catalogIds().has(value) || CORE_PROVIDER_IDS.has(value)) return value;
  if (value === "custom" || value.startsWith("custom:") || value.startsWith("custom-")) {
    const name = value.replace(/^custom[:-]/, "");
    return catalogIds().has(name) ? name : "custom";
  }
  return "other";
}

// 主流模型家族前缀。归一化后的模型名必须以其中之一开头才原样上报，
// 否则记 `other`（避免用户自定义的模型名带出信息）。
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

/**
 * 模型名归一化：去掉 `vendor/` 前缀、方括号标签、日期后缀，转小写，只留
 * `[a-z0-9._-]`。家族前缀不在白名单里的记 `other`；空值记 `unknown`。
 */
export function normalizeModelName(raw: string | undefined | null): string {
  let value = (raw ?? "").trim().toLowerCase();
  if (!value) return "unknown";
  value = value.replace(/[[【(（][^\]】)）]*[\]】)）]/g, "");
  const slash = value.lastIndexOf("/");
  if (slash >= 0) value = value.slice(slash + 1);
  value = value.replace(/:.*$/, "");
  value = value.replace(/[-_@]?20\d{2}-?\d{2}-?\d{2}$/, "");
  value = value.replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!value) return "unknown";
  if (!MODEL_FAMILIES.some((family) => value.startsWith(family))) return "other";
  return value.slice(0, MAX_MODEL_LENGTH);
}

/** 语言只报「语言-地区」两段（如 zh-CN），不报扩展子标签。 */
export function telemetryLocale(raw: string | undefined | null): string {
  const value = (raw ?? "").trim();
  const match = /^([a-zA-Z]{2,3})(?:[-_]([a-zA-Z]{2}|\d{3}))?(?=$|[-_])/.exec(value);
  if (!match) return "unknown";
  return match[2] ? `${match[1]!.toLowerCase()}-${match[2]!.toUpperCase()}` : match[1]!.toLowerCase();
}
