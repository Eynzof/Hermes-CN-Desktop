/**
 * 生图服务配置（config.yaml 的 `image_gen` 段）的读写。
 *
 * Core（P-085 起）的 OpenAI 生图后端可以接 OpenAI 兼容中转站：
 * `image_gen.provider: openai` + `image_gen.openai.provider: custom:<名称>` 时，
 * 复用「模型」里已保存的自定义渠道的地址和密钥，向 `<base_url>/images/generations`
 * 发请求；`image_gen.openai.model` 不在内置目录里时原样发送。
 *
 * `PUT /api/config` 是深合并，删除键不会生效，所以「清空」一律写空字符串
 * （Core 把空字符串当作未设置）。
 */

export const IMAGE_GEN_OFF = "off";
export const IMAGE_GEN_OPENAI = "openai";
const OTHER_PREFIX = "other:";

/** 选择器的值：`off` / `openai`（官方 API）/ `custom:<名称>`（自定义渠道）/ `other:<后端>`（只读保留）。 */
export type ImageGenBackendValue = string;

export interface ImageGenState {
  backend: ImageGenBackendValue;
  model: string;
}

/** 中转站常见的生图模型名；仅作候选，用户可以输入任意名称。 */
export const RELAY_IMAGE_MODEL_SUGGESTIONS = [
  "gpt-image-2",
  "gpt-image-2.5-flare",
  "gpt-image-2.5-sunburst",
  "gpt-image-2.6-flare",
  "gpt-image-2.6-sunburst",
];

/** Core 内置的 OpenAI 官方档位（gpt-image-2 的 low/medium/high 质量）。 */
export const OPENAI_IMAGE_TIERS = ["gpt-image-2-low", "gpt-image-2-medium", "gpt-image-2-high"];

/** 其它由 Core 插件提供、在桌面端只做展示的后端。 */
const OTHER_BACKEND_LABELS: Record<string, string> = {
  fal: "FAL",
  krea: "Krea",
  xai: "xAI Grok Imagine",
  openrouter: "OpenRouter",
  deepinfra: "DeepInfra",
  "openai-codex": "ChatGPT / Codex 登录",
  nous: "Nous Portal",
};

function asRecord(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, any>) : {};
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** 与 Core `_normalize_custom_provider_name` 及桌面端自定义渠道 id 的规则一致。 */
export function normalizeCustomProviderRef(value: string): string {
  const name = value.trim().replace(/^custom:/i, "").toLowerCase().replace(/\s+/g, "-");
  return name ? `custom:${name}` : "";
}

export function isOtherBackend(value: ImageGenBackendValue): boolean {
  return value.startsWith(OTHER_PREFIX);
}

export function otherBackendName(value: ImageGenBackendValue): string {
  return value.slice(OTHER_PREFIX.length);
}

export function otherBackendLabel(provider: string): string {
  return OTHER_BACKEND_LABELS[provider] ?? provider;
}

export function imageGenStateFromConfig(config: Record<string, any> | undefined): ImageGenState {
  const section = asRecord(config?.image_gen);
  const provider = str(section.provider);
  if (!provider) return { backend: IMAGE_GEN_OFF, model: "" };
  if (provider !== IMAGE_GEN_OPENAI) {
    return { backend: `${OTHER_PREFIX}${provider}`, model: str(section.model) };
  }
  const openai = asRecord(section.openai);
  const named = str(openai.provider);
  // 手写了 base_url 的旧配置不归入某个渠道：按官方 API 展示，保存时也不动 base_url。
  const backend = named && !str(openai.base_url) ? normalizeCustomProviderRef(named) : IMAGE_GEN_OPENAI;
  return { backend, model: str(openai.model) };
}

export function buildImageGenUpdate(
  config: Record<string, any>,
  next: ImageGenState,
): Record<string, any> {
  const section = asRecord(config.image_gen);
  const openai = asRecord(section.openai);
  const model = next.model.trim();

  if (next.backend === IMAGE_GEN_OFF) {
    return { ...config, image_gen: { ...section, provider: "" } };
  }
  if (isOtherBackend(next.backend)) {
    // 其它后端由 CLI / config.yaml 管理，桌面端只保留现状。
    return config;
  }
  if (next.backend === IMAGE_GEN_OPENAI) {
    return {
      ...config,
      image_gen: {
        ...section,
        provider: IMAGE_GEN_OPENAI,
        openai: { ...openai, provider: "", model },
      },
    };
  }
  // 自定义渠道：地址和密钥都从渠道取，清掉会覆盖它们的 base_url / key_env。
  return {
    ...config,
    image_gen: {
      ...section,
      provider: IMAGE_GEN_OPENAI,
      openai: {
        ...openai,
        provider: normalizeCustomProviderRef(next.backend),
        base_url: "",
        key_env: "",
        model,
      },
    },
  };
}

/** 从渠道 /models 列表里挑出像生图模型的 id。 */
export function pickImageModelIds(ids: string[]): string[] {
  return ids.filter((id) => /image|dall-?e|imagen|flux|seedream|kolors|cogview|wanx|sdxl|stable-diffusion|midjourney/i.test(id));
}

export function imageGenModelOptions(backend: ImageGenBackendValue, discovered: string[], current: string): string[] {
  const base = backend === IMAGE_GEN_OPENAI ? OPENAI_IMAGE_TIERS : RELAY_IMAGE_MODEL_SUGGESTIONS;
  return Array.from(new Set([...discovered, ...base, current].filter(Boolean)));
}

/** 标签页上的简短状态。 */
export function describeImageGen(state: ImageGenState, customName: (id: string) => string | undefined): string {
  if (state.backend === IMAGE_GEN_OFF) return "未启用";
  if (isOtherBackend(state.backend)) return otherBackendLabel(otherBackendName(state.backend));
  const name = state.backend === IMAGE_GEN_OPENAI ? "OpenAI" : customName(state.backend) ?? state.backend.replace(/^custom:/, "");
  return state.model ? `${name} · ${state.model}` : name;
}
