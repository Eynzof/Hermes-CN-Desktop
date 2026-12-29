// Lightweight Jotai state shared between the top-right bell trigger in
// `ShellFloatingToolbar` and the global `NotificationInboxHost` in `AppShell`.
//
// Keeping this module free of TanStack Query hooks ensures `ShellFloatingToolbar`
// can still be rendered in isolated component tests without a `QueryClientProvider`.

import { atom } from "jotai";

export type NotificationInboxTab = "inbox" | "announcements";
export type NotificationBellBadgeMode = "urgent" | "dot" | "none";

export interface NotificationInboxBadgeSummary {
  urgentCount: number;
  recentUnreadCount: number;
  /** Count of Tab 1 workspace inbox items only (urgent blockers + recent activity, excluding announcements). */
  inboxItemCount: number;
  announcementUnreadCount: number;
  badgeMode: NotificationBellBadgeMode;
  hasCriticalBanner: boolean;
}

export const EMPTY_INBOX_BADGE: NotificationInboxBadgeSummary = {
  urgentCount: 0,
  recentUnreadCount: 0,
  inboxItemCount: 0,
  announcementUnreadCount: 0,
  badgeMode: "none",
  hasCriticalBanner: false,
};

export const notificationInboxOpenAtom = atom<boolean>(false);
export const notificationInboxTabAtom = atom<NotificationInboxTab>("inbox");
export const notificationInboxBadgeAtom = atom<NotificationInboxBadgeSummary>(EMPTY_INBOX_BADGE);

export const toggleNotificationInboxAtom = atom(null, (get, set) => {
  const nextOpen = !get(notificationInboxOpenAtom);
  if (nextOpen) {
    const badge = get(notificationInboxBadgeAtom);
    // When workspace inbox has no items but unread official announcements exist
    // (including critical/warning announcements), default focus to 系统公告.
    if (badge.inboxItemCount === 0 && badge.announcementUnreadCount > 0) {
      set(notificationInboxTabAtom, "announcements");
    } else if (badge.inboxItemCount > 0) {
      set(notificationInboxTabAtom, "inbox");
    }
  }
  set(notificationInboxOpenAtom, nextOpen);
});
