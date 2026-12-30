import type { SessionRosterBadge as SessionRosterBadgeData } from "@/stores/subagent-roster";
import s from "./session-roster-badge.module.css";

export interface SessionRosterBadgeProps {
  badge?: SessionRosterBadgeData | null;
  hideOnHover?: boolean;
}

/**
 * Restrained operational pill shown on left-sidebar session rows when
 * `subagent.roster` or the live subagent store reports active/failed children.
 * Never expands indented child rows inside the sidebar.
 */
export function SessionRosterBadge({ badge, hideOnHover = false }: SessionRosterBadgeProps) {
  if (!badge) return null;
  return (
    <span
      className={s.pill}
      data-testid="session-roster-badge"
      data-tone={badge.tone}
      data-hide-on-hover={hideOnHover ? "true" : undefined}
      title={badge.title}
    >
      <span className={s.dot} data-tone={badge.tone} aria-hidden="true" />
      <span>{badge.label}</span>
    </span>
  );
}
