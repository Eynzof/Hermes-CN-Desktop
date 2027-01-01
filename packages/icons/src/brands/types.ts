import type { SVGProps } from "react";

export type BrandIconVariant = "color" | "mono";

export const IM_PLATFORM_IDS = [
  "feishu",
  "weixin",
  "wecom",
  "dingtalk",
  "qq",
  "telegram",
  "discord",
  "slack",
] as const;

export type ImPlatformBrandId = (typeof IM_PLATFORM_IDS)[number];

export type ImPlatformInput =
  | ImPlatformBrandId
  | "lark"
  | "wechat"
  | "qqbot"
  | "tg"
  | (string & {});

export const MODEL_BRAND_IDS = [
  "claude",
  "gemini",
  "openai",
  "deepseek",
  "qwen",
  "grok",
  "glm",
  "kimi",
  "minimax",
  "doubao",
  "meta",
  "mistral",
  "local",
  "unknown",
] as const;

export type ModelBrandId = (typeof MODEL_BRAND_IDS)[number];

export type KnownModelBrandId = Exclude<ModelBrandId, "unknown">;

export const CODING_AGENT_BRAND_IDS = [
  "deepseek",
  "openai",
  "antigravity",
  "claude",
  "gemini",
  "opencode",
  "pi",
  "zcode",
  "qwen",
  "kimi",
  "qoder",
  "codebuddy",
  "trae",
  "minimax",
  "cursor",
] as const;

export type CodingAgentBrandId = (typeof CODING_AGENT_BRAND_IDS)[number];

export type CodingAgentBrandInput =
  | CodingAgentBrandId
  | "dsh"
  | "codex"
  | "agy"
  | "claude-code"
  | "gemini-cli"
  | "qwen-code"
  | "kimi-code"
  | "traecli"
  | "mcode"
  | "cursor-agent"
  | "glm"
  | (string & {});

export interface CodingAgentBrandIconProps
  extends Omit<SVGProps<SVGSVGElement>, "color" | "strokeWidth"> {
  /** Coding agent brand or agent ID (e.g. "deepseek", "antigravity", "opencode", "pi", "zcode", "qoder", "codebuddy", "trae", "cursor"). */
  brand: CodingAgentBrandInput | null | undefined;
  /** Icon width and height in pixels (or CSS length). Defaults to 20. */
  size?: number | string;
  /** Color treatment: official brand palette ("color") or single-ink ("mono"). Defaults to "color". */
  variant?: BrandIconVariant;
  /** Optional explicit color override (applied to SVG currentColor). */
  color?: string;
  /** Optional stroke width forwarded to fallback duotone icon. */
  strokeWidth?: number;
}

export interface ModelBrandResolveInput {
  model?: string | null;
  provider?: string | null;
  baseUrl?: string | null;
}

export interface ImPlatformIconProps
  extends Omit<SVGProps<SVGSVGElement>, "color" | "strokeWidth"> {
  /** IM platform identifier or alias (e.g. "feishu", "lark", "weixin", "wechat", "wecom", "dingtalk", "qq", "qqbot", "telegram", "discord", "slack"). */
  platform: ImPlatformInput | null | undefined;
  /** Icon width and height in pixels (or CSS length). Defaults to 16. */
  size?: number | string;
  /** Color treatment: official brand palette ("color") or single-ink ("mono"). Defaults to "color". */
  variant?: BrandIconVariant;
  /** Optional explicit color override (applied to SVG currentColor). */
  color?: string;
  /** Optional stroke width forwarded to fallback duotone icon. */
  strokeWidth?: number;
}

export interface ModelBrandIconProps
  extends Omit<SVGProps<SVGSVGElement>, "color" | "strokeWidth"> {
  /** Explicit model family brand. When omitted, resolved from model/provider/baseUrl. */
  brand?: ModelBrandId;
  /** Model identifier (e.g. "anthropic/claude-opus-5-6", "huihui-qwen4-35b-a3b-abliterated-ud-q6_k_xl"). */
  model?: string | null;
  /** Provider slug or display name (e.g. "anthropic", "openrouter", "ollama"). */
  provider?: string | null;
  /** Optional API base URL (used to detect official endpoints or local runtimes like 127.0.0.1:11434). */
  baseUrl?: string | null;
  /** Icon width and height in pixels (or CSS length). Defaults to 16. */
  size?: number | string;
  /** Color treatment: official brand palette ("color") or single-ink ("mono"). Defaults to "color". */
  variant?: BrandIconVariant;
  /** Optional explicit color override (applied to SVG currentColor). */
  color?: string;
  /** Optional stroke width forwarded to fallback duotone icon. */
  strokeWidth?: number;
}
