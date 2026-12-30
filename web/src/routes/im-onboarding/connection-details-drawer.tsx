import { useRef, useState, type ReactNode } from "react";
import type { MessagingPlatformInfo } from "@hermes/protocol";
import { Collapsible, CollapsibleChevron } from "@/components/ui/collapsible";
import type { ImDiagnosticBundle, ImOnboardingPlatform } from "@/lib/im-onboarding-diagnostics";
import { runtime } from "@/lib/runtime";
import s from "../im-onboarding.module.css";
import c from "./im-cards.module.css";
import { DiagnosticAssistant, DisconnectPlatformSection } from "./shared";

export interface CredentialSummaryRow {
  label: string;
  value: string;
}

export interface ConnectionDetailsDrawerProps {
  platform: ImOnboardingPlatform;
  platformLabel: string;
  /** Single-line collapsed summary label. */
  summaryLabel: string;
  /** Redacted credential/connection metadata rows (never raw secrets). */
  summaryRows: readonly CredentialSummaryRow[];
  /** Optional manual credentials form or link to env-vars. */
  manualSection?: ReactNode;
  /** Optional platform permission checklist / import JSON / console guide. */
  consoleSection?: ReactNode;
  diagnosticBundle: ImDiagnosticBundle;
  onAskHermes: () => void;
  askingHermes: boolean;
  askError?: string | null;
  platformInfo?: MessagingPlatformInfo | null;
  hasSavedCredentials: boolean;
  onDisconnected?: () => void;
  /** Controlled open override (e.g. when QR error expands manual credentials). */
  open?: boolean;
  onOpenChange?: (next: boolean) => void;
}

export function ConnectionDetailsDrawer({
  platform,
  platformLabel,
  summaryLabel,
  summaryRows,
  manualSection,
  consoleSection,
  diagnosticBundle,
  onAskHermes,
  askingHermes,
  askError,
  platformInfo,
  hasSavedCredentials,
  onDisconnected,
  open: controlledOpen,
  onOpenChange,
}: ConnectionDetailsDrawerProps) {
  const isRemote = runtime.isRemote();
  const [internalOpen, setInternalOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const disconnectRef = useRef<HTMLDivElement>(null);

  const open = controlledOpen ?? internalOpen;
  const setOpen = (next: boolean) => {
    if (onOpenChange) onOpenChange(next);
    else setInternalOpen(next);
  };

  const handleQuickDisconnect = () => {
    if (!open) setOpen(true);
    window.requestAnimationFrame(() => {
      disconnectRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    });
  };

  return (
    <section className={c.detailsCard} aria-label="连接详情与排障">
      <div className={c.detailsBar}>
        <button
          ref={triggerRef}
          type="button"
          className={c.detailsToggle}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <CollapsibleChevron open={open} lockstep size={12} />
          <span>{summaryLabel}</span>
        </button>

        <div className={c.detailsQuickActions}>
          <button
            type="button"
            className={`${s.btn} ${s.btnSm} ${s.btnGhost}`}
            onClick={onAskHermes}
            disabled={askingHermes}
          >
            {askingHermes ? "正在打开…" : "让 Hermes 排查"}
          </button>
          {hasSavedCredentials ? (
            <button
              type="button"
              className={`${s.btn} ${s.btnSm} ${s.btnDangerGhost}`}
              disabled={isRemote}
              onClick={handleQuickDisconnect}
            >
              停用并清除凭证
            </button>
          ) : null}
        </div>
      </div>

      <Collapsible open={open} progressTargetRef={triggerRef} anchorRef={triggerRef}>
        <div className={c.detailsBody} data-open={open ? "true" : undefined}>
          {summaryRows.length > 0 ? (
            <div className={c.summaryGrid}>
              {summaryRows.map((row) => (
                <div className={c.summaryCell} key={row.label}>
                  <span>{row.label}</span>
                  <b>{row.value}</b>
                </div>
              ))}
            </div>
          ) : null}

          {manualSection}
          {consoleSection}

          <DiagnosticAssistant
            bundle={diagnosticBundle}
            onAskHermes={onAskHermes}
            asking={askingHermes}
            askError={askError}
          />

          <div ref={disconnectRef}>
            <DisconnectPlatformSection
              platform={platform}
              platformLabel={platformLabel}
              platformInfo={platformInfo}
              hasSavedCredentials={hasSavedCredentials}
              onDisconnected={onDisconnected}
            />
          </div>
        </div>
      </Collapsible>
    </section>
  );
}
