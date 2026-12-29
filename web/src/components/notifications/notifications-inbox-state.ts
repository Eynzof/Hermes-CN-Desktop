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
  announcementUnreadCount: number;
  badgeMode: NotificationBellBadgeMode;
  hasCriticalBanner: boolean;
}

export const EMPTY_INBOX_BADGE: NotificationInboxBadgeSummary = {
  urgentCount: 0,
  recentUnreadCount: 0,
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
    // When opening from idle with no pending inbox items but unread announcements,
    // default focus onto the announcements tab for immediate visibility.
    if (badge.urgentCount === 0 && badge.recentUnreadCount === 0 && badge.announcementUnreadCount > 0) {
      set(notificationInboxTabAtom, "announcements");
    }
  }
  set(notificationInboxOpenAtom, nextOpen);
});
