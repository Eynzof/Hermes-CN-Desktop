import {
  AiAudioIcon,
  AiReasoningIcon,
  AiToolsIcon,
  AiTurboIcon,
  AiVideoIcon,
  DocImageIcon,
  DocPdfIcon,
  SysUnlockIcon,
  UiSlidersIcon,
} from "@hermes/icons";
import type { ModelUsageEntry } from "@/lib/model-usage-log";
import type { ProviderCatalogModel } from "@/lib/provider-catalog";

export const LIVE_DISCOVERY_FALLBACK_WARNING =
  "Live model discovery is unavailable; showing bundled fallback models.";

export const MODEL_PICKER_MAX_AUTO_REFRESH = 2;

const NORMALIZED_FALLBACK_WARNING = LIVE_DISCOVERY_FALLBACK_WARNING.toLowerCase();

export function isLiveDiscoveryFallbackWarning(warning: string): boolean {
  return warning.trim().toLowerCase() === NORMALIZED_FALLBACK_WARNING;
}

export function localizeModelPickerWarning(
  warning: string,
  options?: { autoRefreshExhausted?: boolean },
): string {
  const trimmed = warning.trim();
  if (!trimmed) return "";
  if (trimmed.toLowerCase() === NORMALIZED_FALLBACK_WARNING) {
    return options?.autoRefreshExhausted
      ? "在线模型列表暂未同步，当前展示内置列表，可点击刷新重试"
      : "正在同步在线模型列表，当前暂展示内置列表（部分账号专属模型将在同步完成后显示）";
  }
  return trimmed;
}

export interface ProviderFilterOption {
  slug: string;
  label: string;
  count: number;
  isCurrent: boolean;
}

export function buildProviderFilterOptions(
  candidates: readonly { providerSlug: string; providerName: string }[],
  currentProvider?: string | null,
): ProviderFilterOption[] {
  const bySlug = new Map<string, ProviderFilterOption>();
  for (const candidate of candidates) {
    const slug = candidate.providerSlug;
    if (!slug) continue;
    const existing = bySlug.get(slug);
    if (existing) {
      existing.count += 1;
      continue;
    }
    bySlug.set(slug, {
      slug,
      label: candidate.providerName || slug,
      count: 1,
      isCurrent: Boolean(currentProvider && slug === currentProvider),
    });
  }
  return Array.from(bySlug.values()).sort((a, b) => {
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
    return a.label.localeCompare(b.label, "zh-Hans-CN");
  });
}

export function candidateMatchesProvider(
  candidate: { providerSlug: string },
  activeProvider: string | null,
): boolean {
  if (!activeProvider) return true;
  return candidate.providerSlug === activeProvider;
}

export type CapabilityKey =
  | "vision"
  | "audio"
  | "video"
  | "pdf"
  | "tools"
  | "reasoning"
  | "reasoningControl"
  | "openWeights"
  | "context128k"
  | "context1m";

export interface CapDescriptor {
  key: CapabilityKey;
  label: string;
  Icon: typeof DocImageIcon;
  match: (caps: ProviderCatalogModel | null) => boolean;
}

export const CAPABILITIES: CapDescriptor[] = [
  { key: "vision", label: "视觉", Icon: DocImageIcon, match: (c) => Boolean(c?.supportsVision) },
  { key: "audio", label: "音频理解", Icon: AiAudioIcon, match: (c) => Boolean(c?.supportsAudio) },
  { key: "video", label: "视频理解", Icon: AiVideoIcon, match: (c) => Boolean(c?.supportsVideo) },
  { key: "pdf", label: "可读取 PDF", Icon: DocPdfIcon, match: (c) => Boolean(c?.supportsPdf) },
  { key: "tools", label: "工具调用", Icon: AiToolsIcon, match: (c) => Boolean(c?.supportsTools) },
  { key: "reasoning", label: "深度推理", Icon: AiReasoningIcon, match: (c) => Boolean(c?.supportsReasoning) },
  {
    key: "reasoningControl",
    label: "可调推理",
    Icon: UiSlidersIcon,
    match: (c) => Boolean(c?.supportsReasoningControl),
  },
  { key: "openWeights", label: "开源", Icon: SysUnlockIcon, match: (c) => Boolean(c?.openWeights) },
  {
    key: "context128k",
    label: "≥ 128K 上下文",
    Icon: AiTurboIcon,
    match: (c) => (c?.contextWindow ?? 0) >= 128_000,
  },
  {
    key: "context1m",
    label: "≥ 1M 上下文",
    Icon: AiTurboIcon,
    match: (c) => (c?.contextWindow ?? 0) >= 1_000_000,
  },
];

export function capabilityChips(caps: ProviderCatalogModel | null): { key: string; label: string; Icon: typeof DocImageIcon }[] {
  if (!caps) return [];
  const chips: { key: string; label: string; Icon: typeof DocImageIcon }[] = [];
  if (caps.contextWindow) {
    chips.push({
      key: "ctx",
      label: caps.contextWindow >= 1_000_000
        ? `${Math.round(caps.contextWindow / 1_000_000)}M`
        : `${Math.round(caps.contextWindow / 1_000)}K`,
      Icon: AiTurboIcon,
    });
  }
  if (caps.supportsTools) chips.push({ key: "tools", label: "工具", Icon: AiToolsIcon });
  if (caps.supportsReasoning) chips.push({ key: "reasoning", label: "推理", Icon: AiReasoningIcon });
  if (caps.supportsVision) chips.push({ key: "vision", label: "视觉", Icon: DocImageIcon });
  if (caps.supportsAudio) chips.push({ key: "audio", label: "音频", Icon: AiAudioIcon });
  if (caps.supportsVideo) chips.push({ key: "video", label: "视频", Icon: AiVideoIcon });
  if (caps.supportsPdf) chips.push({ key: "pdf", label: "可读取 PDF", Icon: DocPdfIcon });
  if (caps.supportsReasoningControl) {
    chips.push({ key: "reasoning-control", label: "可调推理", Icon: UiSlidersIcon });
  }
  if (caps.openWeights) chips.push({ key: "open-weights", label: "开源", Icon: SysUnlockIcon });
  return chips;
}

export function formatUsageMeta(entry: ModelUsageEntry | undefined, now = Date.now()): string {
  if (!entry) return "";
  const ageMs = Math.max(0, now - entry.lastUsedAt);
  const minutes = Math.floor(ageMs / 60_000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  let when: string;
  if (minutes < 1) when = "刚刚用过";
  else if (minutes < 60) when = `${minutes} 分钟前用过`;
  else if (hours < 24) when = `${hours} 小时前用过`;
  else if (days < 7) when = `${days} 天前用过`;
  else when = "7 天前用过";
  return entry.count > 1 ? `${when} · 累计 ${entry.count} 次` : when;
}
