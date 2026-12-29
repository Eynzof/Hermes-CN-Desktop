import { useNavigate } from "react-router-dom";
import { CtrlCloseIcon, NavExternalIcon, SysShieldAlertIcon } from "@hermes/icons";
import type { OfficialAnnouncement } from "@/lib/announcements-feed";
import { openExternalUrl } from "@/lib/external-links";
import s from "./critical-announcement-banner.module.css";

export interface CriticalAnnouncementBannerProps {
  announcement: OfficialAnnouncement | null;
  onDismiss: () => void;
  onActionTaken?: () => void;
}

export function CriticalAnnouncementBanner({
  announcement,
  onDismiss,
  onActionTaken,
}: CriticalAnnouncementBannerProps) {
  const navigate = useNavigate();

  if (!announcement) return null;

  const action = announcement.action ?? {
    type: "route" as const,
    label: "前往更新",
    target: "/updates",
  };

  const handleAction = () => {
    if (action.type === "route") {
      navigate(action.target);
    } else {
      void openExternalUrl(action.target);
    }
    onActionTaken?.();
  };

  return (
    <div
      className={s.banner}
      role="alert"
      data-testid="critical-announcement-banner"
      data-announcement-id={announcement.id}
      data-no-drag
    >
      <span className={s.icon} aria-hidden="true">
        <SysShieldAlertIcon size={16} />
      </span>

      <div className={s.copy}>
        <strong className={s.title}>{announcement.title}</strong>
        <span className={s.summary}>{announcement.summary}</span>
      </div>

      <div className={s.actions}>
        <button type="button" className={s.ctaBtn} onClick={handleAction}>
          <span>{action.label}</span>
          {action.type === "external" && <NavExternalIcon size={12} aria-hidden="true" />}
        </button>

        <button
          type="button"
          className={s.dismissBtn}
          data-testid="critical-banner-dismiss"
          onClick={onDismiss}
          aria-label="暂不提示此紧急通知"
          title="暂不提示"
        >
          <CtrlCloseIcon size={12} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
