import { useMemo } from "react";
import { Link } from "react-router-dom";
import { DocTreeIcon, ModelBrandIcon, resolveModelBrand } from "@hermes/icons";
import type { MoaPresetConfig } from "@hermes/protocol";
import { useMoaConfig } from "@/hooks/use-moa-config";
import {
  extractMoaPresetName,
  formatMoaPresetReasoningSummary,
  isMoaProvider,
  moaPresetSeatRatio,
} from "@/lib/moa-display";
import type { ComposerModelSelection } from "./composer-types";
import s from "./chat-frosted-header.module.css";

export interface MoaHeaderPillProps {
  presetName: string;
  preset?: MoaPresetConfig;
}

export function MoaHeaderPill({ presetName, preset }: MoaHeaderPillProps) {
  const cleanName = extractMoaPresetName(presetName);
  const ratio = moaPresetSeatRatio(preset);

  const memberBrands = useMemo(() => {
    if (!preset) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const slot of [...preset.reference_models, preset.aggregator]) {
      if (slot.enabled === false) continue;
      if (!slot.model && !slot.provider) continue;
      const brand = resolveModelBrand({ model: slot.model, provider: slot.provider });
      const key = brand || "unknown";
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(key);
      if (out.length >= 3) break;
    }
    return out;
  }, [preset]);

  const tooltip = useMemo(() => {
    const summary = formatMoaPresetReasoningSummary(preset);
    return summary
      ? `MoA · ${cleanName}｜${summary}（点击前往配置）`
      : `MoA · ${cleanName}（点击前往 MoA 预设配置）`;
  }, [cleanName, preset]);

  return (
    <Link
      to={`/models?preset=${encodeURIComponent(cleanName)}#moa`}
      className={s.moaHeaderPill}
      title={tooltip}
      aria-label={tooltip}
      data-testid="chat-header-moa-pill"
      data-no-drag
    >
      <DocTreeIcon size={12} className={s.moaHeaderPillIcon} aria-hidden="true" />
      <span className={s.moaHeaderPillLabel}>{`MoA · ${cleanName}`}</span>
      {memberBrands.length > 0 || ratio ? (
        <span className={s.moaHeaderPillMembers} aria-hidden="true">
          <span className={s.moaHeaderPillSep} />
          {memberBrands.map((brand) => (
            <ModelBrandIcon key={brand} brand={brand as any} size={12} />
          ))}
          {ratio ? <span className={s.moaHeaderPillRatio}>{ratio}</span> : null}
        </span>
      ) : null}
    </Link>
  );
}

/** Self-contained wrapper that lazily fetches MoA preset metadata only when the session uses MoA. */
export function SessionMoaHeaderPill({
  selection,
}: {
  selection: ComposerModelSelection | null | undefined;
}) {
  const isMoa = isMoaProvider(selection?.provider);
  const presetName = isMoa && selection?.model ? extractMoaPresetName(selection.model) : "";
  const { data } = useMoaConfig(Boolean(presetName));
  if (!presetName) return null;
  return <MoaHeaderPill presetName={presetName} preset={data?.presets[presetName]} />;
}
