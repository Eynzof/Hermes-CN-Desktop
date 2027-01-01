import { useId, useRef, useState } from "react";
import { useInRouterContext, useNavigate } from "react-router-dom";
import { CtrlArrowRightIcon, ImResetIcon, NavExternalIcon } from "@hermes/icons";
import { Collapsible, CollapsibleChevron } from "@/components/ui/collapsible";
import {
  ErrorHintsCard,
  inferRemoteErrorSource,
} from "@/components/remote-config/error-hints-card";
import type { RemoteErrorContext } from "@/lib/error-hints";
import { PlacementSlot } from "@/components/remote-config/placement-slot";
import {
  errorNoticeSignature,
  presentError,
  type ErrorPresentation,
  type ErrorPresentationAction,
} from "@/lib/error-presentation";
import { openExternalUrl } from "@/lib/external-links";
import { canGiveFeedback, type FeedbackSeed } from "@/lib/feedback";
import { openFeedback } from "@/stores/feedback";
import { SmoothCollapse } from "../tool-trace";
import s from "../message-timeline.module.css";
import b from "./message-bubble.module.css";
import ns from "./message-system-notices.module.css";

export function CompressedSummaryNotice({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className={s.systemNoticeTitle}>历史上下文已压缩摘要</div>
      {text ? (
        <>
          <SmoothCollapse open={open}>
            <div className={`${s.systemNoticeText} ${b.noticeExtraText}`}>{text}</div>
          </SmoothCollapse>
          <button
            type="button"
            className={s.systemNoticeToggle}
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? "收起摘要" : "查看压缩摘要"}
          </button>
        </>
      ) : null}
    </>
  );
}

export interface FoldableErrorNoticeItem {
  id: string;
  text: string;
  error?: boolean;
  createdAt?: number;
}

export interface FoldedErrorNoticeEntry<T extends FoldableErrorNoticeItem = FoldableErrorNoticeItem> {
  item: T;
  /** Number of consecutive identical errors folded into this entry (>= 1). */
  repeatCount: number;
  /** Stable signature shared by all items in this run. */
  signature: string | null;
  /** IDs of all folded items in chronological order. */
  foldedIds: string[];
}

/**
 * Fold consecutive identical error notices into a single entry with `repeatCount` (`×N`).
 * Non-error items or errors with different signatures break the run cleanly.
 */
export function foldConsecutiveErrorNotices<T extends FoldableErrorNoticeItem>(
  items: readonly T[],
): FoldedErrorNoticeEntry<T>[] {
  const result: FoldedErrorNoticeEntry<T>[] = [];
  for (const item of items) {
    if (!item.error) {
      result.push({
        item,
        repeatCount: 1,
        signature: null,
        foldedIds: [item.id],
      });
      continue;
    }
    const signature = errorNoticeSignature(item.text);
    const previous = result.at(-1);
    if (previous && previous.item.error && previous.signature === signature) {
      previous.item = item;
      previous.repeatCount += 1;
      previous.foldedIds.push(item.id);
    } else {
      result.push({
        item,
        repeatCount: 1,
        signature,
        foldedIds: [item.id],
      });
    }
  }
  return result;
}

function RouterSafeActionButton({
  action,
  roleStyle,
  onExecute,
}: {
  action: ErrorPresentationAction;
  roleStyle: "primary" | "secondary";
  onExecute: (action: ErrorPresentationAction, navigate?: (to: string) => void) => void;
}) {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return (
      <RouterBoundActionButton
        action={action}
        roleStyle={roleStyle}
        onExecute={onExecute}
      />
    );
  }
  return (
    <ActionButtonInner
      action={action}
      roleStyle={roleStyle}
      onClick={() => onExecute(action, undefined)}
    />
  );
}

function RouterBoundActionButton({
  action,
  roleStyle,
  onExecute,
}: {
  action: ErrorPresentationAction;
  roleStyle: "primary" | "secondary";
  onExecute: (action: ErrorPresentationAction, navigate?: (to: string) => void) => void;
}) {
  const navigate = useNavigate();
  return (
    <ActionButtonInner
      action={action}
      roleStyle={roleStyle}
      onClick={() => onExecute(action, navigate)}
    />
  );
}

function ActionButtonInner({
  action,
  roleStyle,
  onClick,
}: {
  action: ErrorPresentationAction;
  roleStyle: "primary" | "secondary";
  onClick: () => void;
}) {
  const icon =
    action.kind === "open_macos_local_network_settings" || action.kind === "open_external" ? (
      <NavExternalIcon size={12} strokeWidth={1.75} aria-hidden="true" />
    ) : action.kind === "retry" ? (
      <ImResetIcon size={12} strokeWidth={1.75} aria-hidden="true" />
    ) : action.kind === "navigate" ? (
      <CtrlArrowRightIcon size={12} strokeWidth={1.75} aria-hidden="true" />
    ) : null;

  return (
    <button
      type="button"
      className={roleStyle === "primary" ? ns.primaryBtn : ns.secondaryLink}
      data-action-role={roleStyle}
      data-action-kind={action.kind}
      onClick={onClick}
    >
      {icon}
      {action.label}
    </button>
  );
}

function ErrorDetailDisclosure({ detail }: { detail: string }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  return (
    <div
      ref={rootRef}
      className={s.errorDetail}
      data-open={open ? "true" : undefined}
      data-testid="error-detail-disclosure"
    >
      <button
        ref={triggerRef}
        type="button"
        className={ns.errorDetailToggle}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
      >
        <CollapsibleChevron open={open} lockstep size={12} />
        <span>详情</span>
      </button>
      <Collapsible
        open={open}
        speed="fast"
        progressTargetRef={rootRef}
        anchorRef={triggerRef}
      >
        <pre id={panelId}>{detail}</pre>
      </Collapsible>
    </div>
  );
}

export interface ErrorNoticeProps {
  text: string;
  onRetry?: () => void;
  /** Explicit stale/settled override. When true, hides all action buttons while preserving factual error copy. */
  settled?: boolean;
  /** Convenience inverse of `settled` (`isLatest === false` auto-settles action buttons). */
  isLatest?: boolean;
  /** Count of consecutive identical errors folded into this notice; renders `×N` badge when > 1. */
  repeatCount?: number;
  /** Optional `/compress` handler; falls back to copying `/compress` with inline guidance only when `compressDisabled` is not set. */
  onCompress?: () => void;
  /** Explicit disable flag for `/compress` (e.g. busy turn or read-only locked session); hides the action without falling back to clipboard guidance. */
  compressDisabled?: boolean;
  /** Optional custom navigation handler for in-app routes. */
  onNavigate?: (to: string) => void;
  /** Optional explicit remote-config error source (defaults to heuristic inference). */
  errorSource?: RemoteErrorContext["source"];
}

const CONNECTION_ERROR_SIGNATURES: ReadonlySet<string> = new Set([
  "gateway_disconnected",
  "network_connection_failed",
  "request_timeout",
  "ssl_cert_error",
  "macos_local_network_permission",
]);

const MODEL_CONFIG_OR_AUTH_ERROR_SIGNATURES: ReadonlySet<string> = new Set([
  "auth_session_expired",
  "missing_credentials",
  "invalid_api_key",
  "insufficient_balance",
  "forbidden_region",
  "model_not_found",
  "ambiguous_provider_model",
  "unsupported_capability",
]);

const SESSION_STORAGE_ERROR_SIGNATURES: ReadonlySet<string> = new Set([
  "session_busy",
  "session_store_corrupt",
  "session_store_busy",
  "storage_unavailable",
]);

/**
 * Route chat error one-click feedback to the accurate supported category and
 * sanitized Chinese summary. Only actual connection/network/timeout/TLS/gateway
 * failures map to `model_connection`; upstream model HTTP/auth/quota/context/
 * format/generic failures map to `ui_freeze_or_bug`.
 */
export function buildErrorNoticeFeedbackSeed(
  shown: Pick<ErrorPresentation, "signature" | "title">,
): FeedbackSeed {
  // Generic signatures include normalized raw text. Never forward it.
  const safeSignature = shown.signature.startsWith("generic:") ? "generic" : shown.signature;
  if (CONNECTION_ERROR_SIGNATURES.has(safeSignature)) {
    const prefix =
      safeSignature === "gateway_disconnected" || safeSignature === "macos_local_network_permission"
        ? "连接异常，"
        : "模型连接异常，";
    return {
      category: "model_connection",
      description: `${prefix}${shown.title}（${safeSignature}）`,
    };
  }
  const prefix = MODEL_CONFIG_OR_AUTH_ERROR_SIGNATURES.has(safeSignature)
    ? "模型配置或鉴权异常，"
    : SESSION_STORAGE_ERROR_SIGNATURES.has(safeSignature)
      ? "会话异常，"
      : "对话回复异常，";
  return {
    category: "ui_freeze_or_bug",
    description: `${prefix}${shown.title}（${safeSignature}）`,
  };
}

export function ErrorNotice({
  text,
  onRetry,
  settled,
  isLatest,
  repeatCount = 1,
  onCompress,
  compressDisabled,
  onNavigate,
  errorSource,
}: ErrorNoticeProps) {
  const [compressFeedback, setCompressFeedback] = useState("");
  const shown = presentError(text);

  // Stale-action settlement (H247 1.8 / P1-1):
  // - Only explicit `settled={true}` or `isLatest={false}` settles ALL action buttons
  //   (including non-retry configuration/system CTAs).
  // - When `settled`/`isLatest` is omitted (e.g. legacy caller omitting `onRetry`),
  //   only the retry button depends on `onRetry`, so non-retry CTAs (检查 API Key,
  //   查看账号订阅, 打开本地网络设置, 压缩上下文) are never accidentally hidden!
  const isSettled =
    settled !== undefined ? settled : isLatest !== undefined ? !isLatest : false;

  const showRetry = Boolean(!isSettled && onRetry && shown.retryable);

  // Enforce at most 1 solid primary button + 1 secondary text link.
  // For `compress_session`, preserve its curated secondary exit (`新开对话`) instead
  // of replacing it with a blind retry button.
  let primaryAction: ErrorPresentationAction | undefined;
  let secondaryAction: ErrorPresentationAction | undefined;
  if (!isSettled) {
    const primaryCandidate =
      shown.action?.kind === "compress_session" && compressDisabled
        ? undefined
        : shown.action;
    if (primaryCandidate) {
      primaryAction = primaryCandidate;
      secondaryAction =
        primaryCandidate.kind === "compress_session"
          ? shown.secondaryAction
          : showRetry
            ? { kind: "retry", label: "重试" }
            : shown.secondaryAction;
    } else if (showRetry) {
      primaryAction = { kind: "retry", label: "重试" };
      secondaryAction = shown.secondaryAction;
    } else {
      primaryAction = shown.secondaryAction;
    }
  }

  const handleAction = (action: ErrorPresentationAction, routerNavigate?: (to: string) => void) => {
    switch (action.kind) {
      case "open_macos_local_network_settings":
      case "open_external":
        void openExternalUrl(action.url);
        return;
      case "retry":
        onRetry?.();
        return;
      case "navigate":
        if (onNavigate) {
          onNavigate(action.to);
        } else if (routerNavigate) {
          routerNavigate(action.to);
        } else if (typeof window !== "undefined") {
          window.location.hash = `#${action.to}`;
        }
        return;
      case "compress_session":
        if (compressDisabled) return;
        if (onCompress) {
          onCompress();
          return;
        }
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(action.command).catch(() => {});
        }
        setCompressFeedback("已复制 /compress，粘贴到输入框发送即可压缩上下文。");
        return;
    }
  };

  return (
    <div
      className={ns.noticeRoot}
      data-settled={isSettled ? "true" : undefined}
      data-error-signature={shown.signature}
    >
      <div className={ns.titleRow}>
        <div className={s.systemNoticeTitle}>{shown.title}</div>
        {!isSettled && canGiveFeedback() && (
          <button
            type="button"
            className={ns.secondaryLink}
            onClick={() => openFeedback(buildErrorNoticeFeedbackSeed(shown))}
          >
            一键反馈
          </button>
        )}
        {repeatCount > 1 ? (
          <span
            className={ns.repeatBadge}
            data-testid="error-repeat-badge"
            aria-label={`连续重复 ${repeatCount} 次`}
          >
            ×{repeatCount}
          </span>
        ) : null}
      </div>
      <div className={s.systemNoticeText}>{shown.hint}</div>
      {shown.detail && shown.detail !== shown.title ? (
        <ErrorDetailDisclosure detail={shown.detail} />
      ) : null}
      {primaryAction || secondaryAction ? (
        <div className={ns.actionsRow} data-testid="error-notice-actions">
          {primaryAction ? (
            <RouterSafeActionButton
              action={primaryAction}
              roleStyle="primary"
              onExecute={handleAction}
            />
          ) : null}
          {secondaryAction ? (
            <RouterSafeActionButton
              action={secondaryAction}
              roleStyle="secondary"
              onExecute={handleAction}
            />
          ) : null}
        </div>
      ) : null}
      {compressFeedback ? (
        <div className={ns.actionFeedback} role="status" data-testid="error-compress-feedback">
          {compressFeedback}
        </div>
      ) : null}
      {!isSettled ? (
        <>
          <ErrorHintsCard
            source={errorSource ?? inferRemoteErrorSource(text)}
            message={text}
            onNavigate={onNavigate}
          />
          <PlacementSlot
            slot="error.recovery"
            variant="compact"
            requireVerified
            onNavigate={onNavigate}
            className={ns.recoverySlot}
          />
        </>
      ) : null}
    </div>
  );
}

/**
 * Convenience renderer that folds consecutive identical error notices (`×N`) and
 * auto-settles all non-tail notices (or all notices when `hasNewerTurns` is true).
 */
export function FoldedErrorNoticeList({
  items,
  hasNewerTurns = false,
  onRetry,
  onCompress,
  onNavigate,
}: {
  items: readonly FoldableErrorNoticeItem[];
  hasNewerTurns?: boolean;
  onRetry?: () => void;
  onCompress?: () => void;
  onNavigate?: (to: string) => void;
}) {
  const folded = foldConsecutiveErrorNotices(items);
  if (folded.length === 0) return null;
  return (
    <div className={ns.foldedList} data-testid="folded-error-notice-list">
      {folded.map((entry, index) => {
        const isTail = !hasNewerTurns && index === folded.length - 1;
        return (
          <ErrorNotice
            key={entry.item.id}
            text={entry.item.text}
            repeatCount={entry.repeatCount}
            isLatest={isTail}
            onRetry={isTail ? onRetry : undefined}
            onCompress={isTail ? onCompress : undefined}
            onNavigate={onNavigate}
          />
        );
      })}
    </div>
  );
}
