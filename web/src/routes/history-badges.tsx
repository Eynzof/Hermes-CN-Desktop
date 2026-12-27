import { ImPlatformIcon, ModelBrandIcon, resolveImPlatform } from "@hermes/icons";
import type { SourceMeta } from "@/lib/source-meta";
import s from "./history.module.css";

export function HistorySourceBadge({ meta }: { meta: SourceMeta }) {
  const imBrand = meta.group === "im" ? resolveImPlatform(meta.key) : null;
  return (
    <span className={s.sourceChip} data-tone={meta.tone}>
      {imBrand ? (
        <ImPlatformIcon
          platform={imBrand}
          size={12}
          className={s.sourceChipIcon}
          aria-hidden="true"
        />
      ) : null}
      <span>{meta.label}</span>
    </span>
  );
}

export function HistoryModelCell({ model }: { model?: string | null }) {
  return (
    <span className={s.cellModel} title={model || undefined}>
      {model ? (
        <>
          <ModelBrandIcon
            model={model}
            size={12}
            className={s.cellModelIcon}
            aria-hidden="true"
          />
          <span className={s.cellModelText}>{model}</span>
        </>
      ) : (
        "—"
      )}
    </span>
  );
}
