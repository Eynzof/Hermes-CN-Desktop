import { ImPlatformIcon, ModelBrandIcon, resolveImPlatform } from "@hermes/icons";
import type { SessionSummary } from "@hermes/protocol";
import { MobileOriginBadge } from "@/components/session-origin-badge";
import { isMobileSession, mobileSessionTooltip, type SourceMeta } from "@/lib/source-meta";
import s from "./history.module.css";

export function HistorySourceBadge({
  meta,
  session,
}: {
  meta: SourceMeta;
  session?: SessionSummary;
}) {
  const mobile = session ? isMobileSession(session) : false;
  const imBrand = meta.group === "im" ? resolveImPlatform(meta.key) : null;

  if (mobile && meta.group !== "im") {
    return (
      <span className={s.sourceCell}>
        <MobileOriginBadge tooltip={mobileSessionTooltip(session)} />
      </span>
    );
  }

  return (
    <span className={s.sourceCell}>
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
      {mobile ? <MobileOriginBadge tooltip={mobileSessionTooltip(session)} /> : null}
    </span>
  );
}

export function HistoryProfileBadge({ label, title }: { label: string; title?: string }) {
  return (
    <span className={s.profileChip} data-testid="history-profile-badge" title={title}>
      {label}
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
