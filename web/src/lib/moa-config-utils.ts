import type { MoaConfigResponse, MoaModelSlot, MoaPresetConfig } from "@hermes/protocol";

export const MOA_SLOT_REASONING_OPTIONS = [
  { value: "", label: "默认" },
  { value: "none", label: "关闭" },
  { value: "minimal", label: "极简" },
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "xhigh", label: "极高" },
  { value: "max", label: "最高" },
  { value: "ultra", label: "极限" },
] as const;

export const MOA_FANOUT_MODES = [
  { value: "user_turn", label: "每轮用户消息（推荐，省 Token）" },
  { value: "per_iteration", label: "每次工具循环" },
  { value: "every_n", label: "每 N 步工具循环" },
] as const;

export type MoaFanoutMode = (typeof MOA_FANOUT_MODES)[number]["value"];

export const MOA_DEGRADED_POLICIES = [
  { value: "loud", label: "显式告知汇总席" },
  { value: "silent", label: "静默降级" },
] as const;

export function cloneMoaSlot(slot: MoaModelSlot): MoaModelSlot {
  return { ...slot };
}

export function cloneMoaPreset(preset: MoaPresetConfig): MoaPresetConfig {
  return {
    ...preset,
    reference_models: preset.reference_models.map(cloneMoaSlot),
    aggregator: cloneMoaSlot(preset.aggregator),
  };
}

export function cloneMoaConfig(config: MoaConfigResponse): MoaConfigResponse {
  const presets: Record<string, MoaPresetConfig> = {};
  for (const [name, preset] of Object.entries(config.presets)) {
    presets[name] = cloneMoaPreset(preset);
  }
  return {
    ...config,
    presets,
  };
}

export interface MoaPresetNameValidation {
  valid: boolean;
  normalized: string;
  error?: string;
}

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const CONSECUTIVE_OR_NONSPACE_WS_RE = /\s{2,}|[\t\r\n]/;
const FLAG_FRAGMENT_RE = /(?:^|\s)--/;

/**
 * Validates a MoA preset name against Core model-switch parsing constraints
 * (DESIGN.md §1.1 & §2.1): rejects empty strings, control chars, consecutive
 * spaces/tabs/newlines, reserved word `reset`, `--` flag fragments, and duplicates.
 */
export function validateMoaPresetName(
  rawName: string,
  existingNames: readonly string[],
  options?: { currentName?: string },
): MoaPresetNameValidation {
  const normalized = rawName.trim();
  if (!normalized) {
    return { valid: false, normalized, error: "请输入预设名称" };
  }
  if (CONTROL_CHAR_RE.test(rawName)) {
    return { valid: false, normalized, error: "预设名称不能包含控制字符" };
  }
  if (CONSECUTIVE_OR_NONSPACE_WS_RE.test(normalized)) {
    return { valid: false, normalized, error: "预设名称不能包含连续空格、制表符或换行" };
  }
  if (normalized.toLowerCase() === "reset") {
    return { valid: false, normalized, error: "“reset” 为系统保留词，不能作为预设名称" };
  }
  if (FLAG_FRAGMENT_RE.test(normalized)) {
    return { valid: false, normalized, error: "预设名称不能包含以 “--” 开头的参数片段" };
  }
  if (normalized.length > 48) {
    return { valid: false, normalized, error: "预设名称长度不能超过 48 个字符" };
  }
  const current = options?.currentName?.trim();
  if (normalized !== current && existingNames.includes(normalized)) {
    return { valid: false, normalized, error: `已存在名为“${normalized}”的预设` };
  }
  return { valid: true, normalized };
}

export function validateMoaPresetSlots(preset: MoaPresetConfig): string | null {
  if (!preset.reference_models.length) {
    return "至少保留 1 个参考席";
  }
  for (let i = 0; i < preset.reference_models.length; i += 1) {
    const slot = preset.reference_models[i]!;
    if (!slot.provider.trim() || !slot.model.trim()) {
      return `参考席 ${i + 1} 尚未完整选择服务商与模型`;
    }
  }
  if (!preset.aggregator.provider.trim() || !preset.aggregator.model.trim()) {
    return "汇总席尚未完整选择服务商与模型";
  }
  if (preset.aggregator.provider.trim().toLowerCase() === "moa") {
    return "汇总席不能选择 MoA 自身";
  }
  for (let i = 0; i < preset.reference_models.length; i += 1) {
    if (preset.reference_models[i]!.provider.trim().toLowerCase() === "moa") {
      return `参考席 ${i + 1} 不能选择 MoA 自身`;
    }
  }
  return null;
}

export function areMoaPresetsEqual(
  a: MoaPresetConfig | null | undefined,
  b: MoaPresetConfig | null | undefined,
): boolean {
  if (!a || !b) return a === b;
  return JSON.stringify(a) === JSON.stringify(b);
}

export function parseMoaFanout(value: string | undefined): {
  mode: MoaFanoutMode;
  everyN: number;
} {
  const raw = (value ?? "user_turn").trim().toLowerCase();
  if (raw === "per_iteration") {
    return { mode: "per_iteration", everyN: 2 };
  }
  const match = raw.match(/^every_n:(\d+)$/);
  if (match) {
    const parsed = Number(match[1]);
    return { mode: "every_n", everyN: Number.isFinite(parsed) && parsed >= 1 ? parsed : 2 };
  }
  return { mode: "user_turn", everyN: 2 };
}

export function serializeMoaFanout(mode: MoaFanoutMode, everyN: number): string {
  if (mode === "per_iteration") return "per_iteration";
  if (mode === "every_n") {
    const safeN = Number.isFinite(everyN) ? Math.max(1, Math.min(99, Math.floor(everyN))) : 2;
    return `every_n:${safeN}`;
  }
  return "user_turn";
}

export function formatMoaFanoutLabel(value: string | undefined): string {
  const parsed = parseMoaFanout(value);
  if (parsed.mode === "per_iteration") return "每次工具循环";
  if (parsed.mode === "every_n") return `每 ${parsed.everyN} 步工具循环`;
  return "每轮用户消息";
}

export function formatMoaAdvancedSummary(preset: MoaPresetConfig): string {
  const fanout = formatMoaFanoutLabel(preset.fanout);
  const timeout =
    typeof preset.reference_timeout === "number" && Number.isFinite(preset.reference_timeout)
      ? `${preset.reference_timeout}s`
      : "默认 900s";
  const policy = preset.degraded_reference_policy?.trim() === "silent"
    ? "静默降级"
    : "显式提示";
  const refTemp = preset.reference_temperature;
  const aggTemp = preset.aggregator_temperature;
  const temp =
    refTemp == null && aggTemp == null
      ? "服务商默认"
      : `参考 ${refTemp ?? "默认"} / 汇总 ${aggTemp ?? "默认"}`;
  return `触发频次 ${fanout} · 参考超时 ${timeout} · 失败降级 ${policy} · 温度 ${temp}`;
}

export interface MoaStarterCandidate {
  providerSlug: string;
  model: string;
}

export type MoaTemplateKind = "dual-review" | "advisor-executor";

export interface MoaTemplateDefinition {
  id: MoaTemplateKind;
  title: string;
  badge: string;
  description: string;
  defaultBaseName: string;
}

export const MOA_STARTER_TEMPLATES: readonly MoaTemplateDefinition[] = [
  {
    id: "dual-review",
    title: "双席交叉评审",
    badge: "2+1",
    description: "两席并行独立盲评，避免锚定偏差，再由汇总席综合裁决。",
    defaultBaseName: "双席交叉评审",
  },
  {
    id: "advisor-executor",
    title: "单席顾问 + 主力执行",
    badge: "1+1",
    description: "一席提供参考视角，主力模型直接结合上下文作答，更省 Token。",
    defaultBaseName: "单席顾问 + 主力执行",
  },
];

export function nextUniquePresetName(baseName: string, existingNames: readonly string[]): string {
  if (!existingNames.includes(baseName)) return baseName;
  for (let n = 2; n < 100; n += 1) {
    const candidate = `${baseName} ${n}`;
    if (!existingNames.includes(candidate)) return candidate;
  }
  return `${baseName} ${Date.now() % 1000}`;
}

/**
 * Picks up to 2 distinct authenticated `(provider, model)` slots from the user's
 * live available model list (preferring distinct providers when possible) so
 * starter templates never insert unconfigured placeholders like dead OpenRouter entries.
 */
export function buildPresetFromTemplate(
  kind: MoaTemplateKind,
  candidates: readonly MoaStarterCandidate[],
  fallbackPreset?: MoaPresetConfig | null,
): MoaPresetConfig {
  const usable = candidates.filter(
    (c) => c.providerSlug && c.providerSlug.toLowerCase() !== "moa" && c.model,
  );
  const first = usable[0];
  const second =
    usable.find((c) => c.providerSlug !== first?.providerSlug) ??
    usable.find((c) => c.model !== first?.model) ??
    first;

  const fallbackFirst: MoaModelSlot = fallbackPreset?.reference_models[0]
    ? cloneMoaSlot(fallbackPreset.reference_models[0])
    : { provider: "", model: "", enabled: true };
  const fallbackAgg: MoaModelSlot = fallbackPreset?.aggregator
    ? cloneMoaSlot(fallbackPreset.aggregator)
    : { ...fallbackFirst };

  const slotA: MoaModelSlot = first
    ? { provider: first.providerSlug, model: first.model, reasoning_effort: null, enabled: true }
    : fallbackFirst;
  const slotB: MoaModelSlot = second
    ? { provider: second.providerSlug, model: second.model, reasoning_effort: null, enabled: true }
    : cloneMoaSlot(slotA);

  if (kind === "dual-review") {
    return {
      enabled: true,
      reference_models: [cloneMoaSlot(slotA), cloneMoaSlot(slotB)],
      aggregator: cloneMoaSlot(first ? slotA : fallbackAgg),
      fanout: "user_turn",
      degraded_reference_policy: "loud",
      reference_timeout: null,
      reference_temperature: null,
      aggregator_temperature: null,
    };
  }

  // 1+1: second model advises, first (primary) model aggregates & executes tools.
  return {
    enabled: true,
    reference_models: [cloneMoaSlot(second ? slotB : slotA)],
    aggregator: cloneMoaSlot(first ? slotA : fallbackAgg),
    fanout: "user_turn",
    degraded_reference_policy: "loud",
    reference_timeout: null,
    reference_temperature: null,
    aggregator_temperature: null,
  };
}
