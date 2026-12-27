import type { MoaPresetConfig } from "@hermes/protocol";
import { resolveModelBrand } from "@hermes/icons";
import { readSessionModelOverride, storedSessionModel } from "@/lib/session-model-override";

export const MOA_PROVIDER_SLUG = "moa";

export function isMoaProvider(provider: string | null | undefined): boolean {
  return typeof provider === "string" && provider.trim().toLowerCase() === MOA_PROVIDER_SLUG;
}

export function extractMoaPresetName(model: string | null | undefined): string {
  const trimmed = model?.trim() ?? "";
  if (!trimmed) return "default";
  if (/^moa[:/]/i.test(trimmed)) {
    const rest = trimmed.slice(4).trim();
    return rest || "default";
  }
  return trimmed;
}

export function formatMoaPresetLabel(presetName: string | null | undefined): string {
  return `MoA · ${extractMoaPresetName(presetName)}`;
}

export function formatMoaCompactBadge(presetName: string | null | undefined): string {
  const name = extractMoaPresetName(presetName);
  const shortName = name.length > 14 ? `${name.slice(0, 13)}…` : name;
  return `MoA · ${shortName}`;
}

/**
 * Formats a MoA reference slot position from Core's 1-based `index` (`1..count`).
 * Defensively guards against legacy 0-based or out-of-range values so the UI
 * never displays `(0/N)` or numerator > denominator such as `(2/1)`.
 */
export function formatMoaReferencePosition(
  index: number | undefined,
  count: number | undefined,
): string {
  if (
    typeof index !== "number" ||
    !Number.isFinite(index) ||
    typeof count !== "number" ||
    !Number.isFinite(count)
  ) {
    return "";
  }
  const safeCount = Math.floor(count);
  if (safeCount <= 0) return "";
  const safeIndex = Math.min(Math.max(1, Math.floor(index)), safeCount);
  return `（${safeIndex}/${safeCount}）`;
}

export interface MoaSessionLike {
  id?: string | null;
  model?: string | null;
  provider?: string | null;
  model_config?: unknown;
}

export function isMoaSession(
  session: MoaSessionLike | null | undefined,
  moaPresetNames?: ReadonlySet<string>,
): boolean {
  if (!session) return false;
  if (isMoaProvider(session.provider)) return true;

  const stored = storedSessionModel({
    model: session.model ?? undefined,
    model_config: session.model_config,
  });
  if (isMoaProvider(stored?.provider)) return true;

  if (session.id) {
    const override = readSessionModelOverride(session.id);
    if (isMoaProvider(override?.provider)) return true;
  }

  const rawModel = session.model?.trim() ?? "";
  if (!rawModel) return false;
  if (/^moa[:/]/i.test(rawModel)) return true;

  // Never misclassify a recognizable model brand (e.g. claude / gpt / gemini) as a MoA preset.
  if (resolveModelBrand({ model: rawModel }) !== "unknown") return false;
  if (moaPresetNames?.has(rawModel)) return true;
  return rawModel.toLowerCase() === "default";
}

function shortSlotModel(model: string): string {
  const trimmed = model.trim();
  const slash = trimmed.lastIndexOf("/");
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
}

export function formatMoaPresetReasoningSummary(preset: MoaPresetConfig | undefined): string {
  if (!preset) return "";
  const activeRefs = preset.reference_models.filter((slot) => slot.enabled !== false);
  const refsSummary = activeRefs
    .map((slot) => {
      const name = shortSlotModel(slot.model);
      return slot.reasoning_effort ? `${name}(${slot.reasoning_effort})` : name;
    })
    .join("、");
  const aggName = shortSlotModel(preset.aggregator.model);
  const aggSummary = preset.aggregator.reasoning_effort
    ? `${aggName}(${preset.aggregator.reasoning_effort})`
    : aggName;
  if (!preset.enabled) {
    return `协作已关闭 · 汇总席：${aggSummary}`;
  }
  return refsSummary
    ? `参考席：${refsSummary} · 汇总席：${aggSummary}`
    : `汇总席：${aggSummary}`;
}
