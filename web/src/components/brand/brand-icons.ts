import type { KnownModelBrandId } from "@hermes/icons";

export {
  IM_BRAND_LABELS,
  IM_PLATFORM_IDS,
  ImPlatformIcon,
  MODEL_BRAND_IDS,
  MODEL_BRAND_LABELS,
  ModelBrandIcon,
  ModelFamilyIcon,
  resolveImPlatform,
  resolveModelBrand,
  type BrandIconVariant,
  type ImPlatformBrandId,
  type ImPlatformIconProps,
  type ImPlatformInput,
  type KnownModelBrandId,
  type ModelBrandIconProps,
  type ModelBrandId,
  type ModelBrandResolveInput,
} from "@hermes/icons";

const OFFICIAL_PROVIDER_BRAND_MAP: Record<string, KnownModelBrandId> = {
  anthropic: "claude",
  openai: "openai",
  gemini: "gemini",
  deepseek: "deepseek",
  bailian: "qwen",
  xai: "grok",
  zhipu: "glm",
  kimi: "kimi",
  minimax: "minimax",
  volcengine: "doubao",
};

/** Maps built-in provider catalog icon keys to inline theme-adaptive official model brand vectors. */
export function providerIconBrand(icon: string | undefined): KnownModelBrandId | null {
  if (!icon) return null;
  return OFFICIAL_PROVIDER_BRAND_MAP[icon.trim().toLowerCase()] ?? null;
}
