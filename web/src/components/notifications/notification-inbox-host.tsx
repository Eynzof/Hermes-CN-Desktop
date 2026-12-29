import { useContext, useEffect, useRef } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useAtom, useSetAtom } from "jotai";
import { useNotificationsInbox } from "@/hooks/use-notifications-inbox";
import { registerGlobalShortcut } from "@/lib/shortcut-registry";
import { CriticalAnnouncementBanner } from "./critical-announcement-banner";
import { NotificationInboxDrawer } from "./notification-inbox-drawer";
import {
  notificationInboxBadgeAtom,
  notificationInboxOpenAtom,
  notificationInboxTabAtom,
  toggleNotificationInboxAtom,
} from "./notifications-inbox-state";

export function isNotificationsInboxShortcut(event: {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
}): boolean {
  if (event.isComposing) return false;
  if (event.key.toLowerCase() !== "i") return false;
  if (event.altKey || !event.shiftKey) return false;
  return Boolean(event.metaKey || event.ctrlKey);
}

/** True when any modal/dialog other than the notification inbox drawer itself is open. */
function hasOtherOpenDialog(): boolean {
  if (typeof document === "undefined") return false;
  const dialogs = document.querySelectorAll('[role="dialog"], [role="alertdialog"]');
  for (const el of dialogs) {
    if (el.getAttribute("data-testid") !== "notification-inbox-drawer") {
      return true;
    }
  }
  return false;
}

export interface NotificationInboxHostProps {
  initialDelayMs?: number;
  announcementsUrl?: string;
}

function NotificationInboxHostInner({
  initialDelayMs,
  announcementsUrl,
}: NotificationInboxHostProps) {
  const [open, setOpen] = useAtom(notificationInboxOpenAtom);
  const [activeTab, setActiveTab] = useAtom(notificationInboxTabAtom);
  const toggleInbox = useSetAtom(toggleNotificationInboxAtom);
  const setBadge = useSetAtom(notificationInboxBadgeAtom);
  const openRef = useRef(open);
  openRef.current = open;

  const inbox = useNotificationsInbox({
    initialDelayMs,
    announcementsUrl,
    loadChangelog: open && activeTab === "announcements",
  });

  useEffect(() => {
    setBadge(inbox.badge);
  }, [inbox.badge, setBadge]);

  // Global ⌘⇧I / Ctrl+Shift+I shortcut (disabled inside editable fields and foreign modal dialogs)
  useEffect(() => {
    return registerGlobalShortcut({
      id: "notifications-inbox.toggle",
      priority: 40,
      allowInEditable: false,
      handler: (event) => {
        if (!isNotificationsInboxShortcut(event)) return false;
        if (!openRef.current && hasOtherOpenDialog()) return false;
        event.preventDefault();
        toggleInbox();
        return true;
      },
    });
  }, [toggleInbox]);

  // Escape closes the drawer only when no higher-layer dialog/alertdialog is active
  useEffect(() => {
    if (!open) return;
    return registerGlobalShortcut({
      id: "notifications-inbox.escape",
      priority: 30,
      allowInEditable: true,
      handler: (event) => {
        if (event.key !== "Escape") return false;
        if (event.defaultPrevented || hasOtherOpenDialog()) return false;
        event.preventDefault();
        setOpen(false);
        return true;
      },
    });
  }, [open, setOpen]);

  return (
    <>
      <CriticalAnnouncementBanner
        announcement={inbox.activeCriticalBanner}
        onDismiss={inbox.dismissActiveCriticalBanner}
        onActionTaken={() => {
          if (inbox.activeCriticalBanner) {
            inbox.markAnnouncementItemRead(inbox.activeCriticalBanner);
          }
        }}
      />

      <NotificationInboxDrawer
        open={open}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        onClose={() => setOpen(false)}
        urgentItems={inbox.urgentItems}
        recentItems={inbox.recentItems}
        unreadAnnouncements={inbox.unreadAnnouncements}
        readAnnouncements={inbox.readAnnouncements}
        updateBrief={inbox.updateBrief}
        refreshingAnnouncements={inbox.refreshingAnnouncements}
        onMarkRecentRead={inbox.markRecentItemRead}
        onMarkAllRecentRead={inbox.markAllRecentRead}
        onMarkAnnouncementRead={inbox.markAnnouncementItemRead}
        onMarkAllAnnouncementsRead={inbox.markAllAnnouncementsRead}
        onRefreshAnnouncements={() => void inbox.refreshAnnouncements()}
      />
    </>
  );
}

/**
 * Mounted once inside `AppShell` to render the top `critical` announcement banner,
 * the global slide-over Notification Center Drawer, and global `⌘⇧I` / `Esc` listeners.
 * Gracefully no-ops if rendered outside a `QueryClientProvider`.
 */
export function NotificationInboxHost(props: NotificationInboxHostProps) {
  const queryClient = useContext(QueryClientContext);
  if (!queryClient) return null;
  return <NotificationInboxHostInner {...props} />;
}
