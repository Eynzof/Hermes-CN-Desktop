import {
  AiTerminalIcon,
  ImChatTextIcon,
  ImDesktopIcon,
  ImMobileIcon,
  ImPlatformIcon,
  resolveImPlatform,
} from "@hermes/icons";
import type { SessionSummary } from "@hermes/protocol";
import {
  MOBILE_ORIGIN_LABEL,
  canonicalChannelKey,
  getSourceMeta,
  isImSession,
  isMobileSession,
  mobileSessionTooltip,
} from "@/lib/source-meta";
import s from "./session-origin-badge.module.css";

export interface MobileOriginBadgeProps {
  variant?: "inline" | "pill" | "corner";
  tooltip?: string;
  testId?: string;
}

/** Unified「手机端」badge shared by sidebar rows, /history, detail header, and user messages. */
export function MobileOriginBadge({
  variant = "inline",
  tooltip = "来自手机端",
  testId,
}: MobileOriginBadgeProps) {
  const variantClass =
    variant === "pill"
      ? `${s.mobileBadge} ${s.mobileBadgePill}`
      : variant === "corner"
        ? `${s.mobileBadge} ${s.mobileBadgeCorner}`
        : s.mobileBadge;
  return (
    <span
      className={variantClass}
      data-mobile-badge="true"
      data-testid={testId}
      title={tooltip}
    >
      <ImMobileIcon size={12} aria-hidden="true" />
      <span>{MOBILE_ORIGIN_LABEL}</span>
    </span>
  );
}

export interface SessionPlatformOriginIndicatorProps {
  session: Pick<SessionSummary, "source" | "initiated_client_kind" | "last_client_kind">;
  /** When false, omit the subtle desktop icon on plain local sessions to keep compact rows minimal. */
  showLocalIcon?: boolean;
}

/** Renders the session's platform/channel icon or unified「手机端」badge. */
export function SessionPlatformOriginIndicator({
  session,
  showLocalIcon = true,
}: SessionPlatformOriginIndicatorProps) {
  if (isImSession(session)) {
    const meta = getSourceMeta(session.source);
    const imBrand = resolveImPlatform(meta.key);
    const channel = canonicalChannelKey(session.source);
    return (
      <span
        className={s.platformIcon}
        data-source-icon={channel}
        data-im="true"
        title={`来源：${meta.label}`}
      >
        {imBrand ? (
          <ImPlatformIcon platform={imBrand} size={12} aria-hidden="true" />
        ) : (
          <ImChatTextIcon size={12} aria-hidden="true" />
        )}
      </span>
    );
  }

  if (isMobileSession(session)) {
    return (
      <MobileOriginBadge
        variant="inline"
        tooltip={mobileSessionTooltip(session)}
      />
    );
  }

  const key = (session.source ?? "").trim().toLowerCase();
  if (key === "cli" || key === "tui") {
    const meta = getSourceMeta(session.source);
    return (
      <span
        className={s.platformIcon}
        data-source-icon={key}
        title={`来源：${meta.label}`}
      >
        <AiTerminalIcon size={12} aria-hidden="true" />
      </span>
    );
  }

  if (!showLocalIcon) return null;
  const meta = getSourceMeta(session.source || "desktop");
  return (
    <span
      className={s.platformIcon}
      data-source-icon="local"
      title={`来源：${meta.label}`}
    >
      <ImDesktopIcon size={12} aria-hidden="true" />
    </span>
  );
}

export function SessionUnreadDot() {
  return (
    <span
      className={s.unreadDot}
      data-testid="session-unread-dot"
      data-unread="true"
      aria-label="有未读消息"
      title="有未读消息"
    />
  );
}
