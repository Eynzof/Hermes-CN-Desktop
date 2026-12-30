import { useEffect, useRef, useState, type ReactNode } from "react";
import QRCode from "qrcode";
import {
  DocChecklistIcon,
  ImQrScanIcon,
  ImRefreshIcon,
  NavExternalIcon,
  SysClockIcon,
  SysFailIcon,
  SysSuccessIcon,
} from "@hermes/icons";
import { SegmentedControl, type SegmentedOption } from "@hermes/shared-ui";
import { Collapsible, CollapsibleChevron } from "@/components/ui/collapsible";
import { runtime } from "@/lib/runtime";
import s from "../im-onboarding.module.css";
import { copyText, openExternal, statusText } from "./shared";

export interface SetupQrPolicySelector {
  label?: string;
  value: string;
  options: readonly SegmentedOption<string>[];
  onChange: (next: string) => void;
}

export interface SetupQrCardProps {
  title: string;
  /** Optional subtitle/status message shown beside or below QR. */
  status?: string;
  statusMessage?: string | null;
  qrData?: string | null;
  qrUrl?: string | null;
  /** True when flow is in post-scan progress (scanned/creating/approving/confirmed/expired/denied/failed). */
  showProgressInsteadOfQr?: boolean;
  /** Caption below the QR code (e.g. "约 5 分钟有效，过期可刷新"). */
  qrCaption?: string;
  /** 3 concise human-readable bullet points explaining what scanning does. */
  bullets: readonly ReactNode[];
  /** Optional inline 3-way private chat policy pill. */
  policySelector?: SetupQrPolicySelector;
  /** Start or refresh QR scan. */
  onStart: () => void;
  startBusy?: boolean;
  /** Poll status immediately (shown while actively polling). */
  onPollOnce?: () => void;
  polling?: boolean;
  pollBusy?: boolean;
  /** Optional note shown near footer (e.g. DingTalk OpenClaw hint). */
  hintNote?: ReactNode;
  /** Collapsible manual credential fallback label & body. */
  manualLabel?: string;
  manualOpen?: boolean;
  onManualOpenChange?: (open: boolean) => void;
  manualPanel?: ReactNode;
  /** Optional slot below the main QR grid (e.g. confirmation summary, save button, error banners). */
  footerSlot?: ReactNode;
}

function qrStatusTone(status?: string): "ok" | "warn" | "error" | "info" | "idle" {
  switch (status) {
    case "confirmed":
      return "ok";
    case "expired":
    case "denied":
    case "failed":
      return "error";
    case "approving":
      return "warn";
    case "pending":
    case "scanned":
    case "creating":
    case "selecting":
    case "publishing":
    case "expired_refreshed":
      return "info";
    default:
      return "idle";
  }
}

export function SetupQrCard({
  title,
  status,
  statusMessage,
  qrData,
  qrUrl,
  showProgressInsteadOfQr = false,
  qrCaption = "二维码仅在本页临时使用",
  bullets,
  policySelector,
  onStart,
  startBusy = false,
  onPollOnce,
  polling = false,
  pollBusy = false,
  hintNote,
  manualLabel,
  manualOpen: controlledManualOpen,
  onManualOpenChange,
  manualPanel,
  footerSlot,
}: SetupQrCardProps) {
  const isRemote = runtime.isRemote();
  const [qrSrc, setQrSrc] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [internalManualOpen, setInternalManualOpen] = useState(false);
  const manualBtnRef = useRef<HTMLButtonElement>(null);

  const manualOpen = controlledManualOpen ?? internalManualOpen;
  const setManualOpen = (next: boolean) => {
    if (onManualOpenChange) onManualOpenChange(next);
    else setInternalManualOpen(next);
  };

  useEffect(() => {
    let cancelled = false;
    setQrSrc(null);
    if (!qrData || showProgressInsteadOfQr) return;
    QRCode.toDataURL(qrData, {
      width: 176,
      margin: 4,
      errorCorrectionLevel: "M",
    })
      .then((next) => {
        if (!cancelled) setQrSrc(next);
      })
      .catch(() => {
        if (!cancelled) setQrSrc(null);
      });
    return () => {
      cancelled = true;
    };
  }, [qrData, showProgressInsteadOfQr]);

  const handleCopyLink = () => {
    const target = qrUrl || qrData;
    if (!target) return;
    copyText(target);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const pillTone = qrStatusTone(status);
  const pillLabel =
    status === "pending"
      ? "等待扫码确认"
      : status
        ? statusText(status)
        : "待开始";
  const hasQr = Boolean(qrData) && !showProgressInsteadOfQr;
  const progressFailed = status === "expired" || status === "denied" || status === "failed";
  const progressDone = status === "confirmed";
  const ProgressIcon = progressFailed
    ? SysFailIcon
    : progressDone
      ? SysSuccessIcon
      : SysClockIcon;

  return (
    <section className={s.card} aria-label={title}>
      <div className={s.qrCardGrid}>
        <div className={s.qrFrame} data-has-qr={qrSrc ? "true" : undefined} aria-label="二维码区域">
          {showProgressInsteadOfQr ? (
            <div className={s.qrProgressBox} data-tone={pillTone} role="status">
              <ProgressIcon size={24} aria-hidden="true" />
              <b>{statusText(status)}</b>
              <span>{statusMessage || "正在等待手机端完成确认…"}</span>
            </div>
          ) : qrSrc ? (
            <>
              <img className={s.qrImg} src={qrSrc} alt="扫码接入二维码" />
              <span className={s.qrCaption}>{qrCaption}</span>
            </>
          ) : (
            <div className={s.qrEmptyState}>
              <ImQrScanIcon size={24} aria-hidden="true" />
              <button
                type="button"
                className={`${s.btn} ${s.primary}`}
                onClick={onStart}
                disabled={startBusy || isRemote}
              >
                <ImQrScanIcon size={12} aria-hidden="true" />
                <span>{startBusy ? "生成中…" : "开始扫码"}</span>
              </button>
              <span className={s.qrCaption}>{qrCaption}</span>
            </div>
          )}
        </div>

        <div className={s.qrRight}>
          <div className={s.qrHeadRow}>
            <h2 className={s.qrHeadTitle}>{title}</h2>
            <span className={s.statusPill} data-tone={pillTone}>
              <span className={s.statusDot} data-tone={pillTone} aria-hidden="true" />
              <span>{pillLabel}</span>
            </span>
          </div>

          {statusMessage ? (
            <p className={s.qrStatusMsg} role="status">
              {statusMessage}
            </p>
          ) : null}

          <ul className={s.bulletList}>
            {bullets.map((bullet, idx) => (
              <li key={idx}>{bullet}</li>
            ))}
          </ul>

          {policySelector ? (
            <div className={s.inlinePolicyRow}>
              <span className={s.inlinePolicyLabel}>
                {policySelector.label ?? "接入后谁可以私聊"}
              </span>
              <SegmentedControl
                ariaLabel={policySelector.label ?? "接入后谁可以私聊"}
                size="sm"
                value={policySelector.value}
                options={policySelector.options}
                onValueChange={(next) => {
                  if (!isRemote) policySelector.onChange(next);
                }}
              />
            </div>
          ) : null}

          <div className={s.qrFooterRow}>
            <div className={s.cardActions}>
              {hasQr || showProgressInsteadOfQr ? (
                <button
                  type="button"
                  className={s.btn}
                  onClick={onStart}
                  disabled={startBusy || isRemote}
                >
                  <ImRefreshIcon size={12} aria-hidden="true" />
                  <span>{showProgressInsteadOfQr ? "重新扫码" : "刷新二维码"}</span>
                </button>
              ) : null}
              {onPollOnce && (hasQr || polling || Boolean(status)) ? (
                <button
                  type="button"
                  className={s.btn}
                  onClick={onPollOnce}
                  disabled={!polling || pollBusy || startBusy || isRemote}
                >
                  <ImRefreshIcon size={12} aria-hidden="true" />
                  <span>立即检查</span>
                </button>
              ) : null}
              {hasQr && (qrUrl || qrData) ? (
                <button
                  type="button"
                  className={s.btn}
                  onClick={handleCopyLink}
                >
                  <DocChecklistIcon size={12} aria-hidden="true" />
                  <span>{copied ? "已复制" : "复制备用链接"}</span>
                </button>
              ) : null}
              {hasQr && qrUrl ? (
                <button
                  type="button"
                  className={`${s.btn} ${s.btnGhost}`}
                  onClick={() => openExternal(qrUrl)}
                >
                  <span>打开链接</span>
                  <NavExternalIcon size={12} aria-hidden="true" />
                </button>
              ) : null}
            </div>

            {manualLabel && manualPanel ? (
              <button
                ref={manualBtnRef}
                type="button"
                className={s.linkBtn}
                aria-expanded={manualOpen}
                onClick={() => setManualOpen(!manualOpen)}
              >
                <span>{manualLabel}</span>
                <CollapsibleChevron open={manualOpen} lockstep size={12} />
              </button>
            ) : null}
          </div>

          {hintNote ? <div className={s.qrHintNote}>{hintNote}</div> : null}
        </div>
      </div>

      {manualPanel ? (
        <Collapsible
          open={manualOpen}
          progressTargetRef={manualBtnRef}
          anchorRef={manualBtnRef}
        >
          <div className={s.manualCollapseBody} data-open={manualOpen ? "true" : undefined}>
            {manualPanel}
          </div>
        </Collapsible>
      ) : null}

      {footerSlot ? <div className={s.qrExtraSlot}>{footerSlot}</div> : null}
    </section>
  );
}
