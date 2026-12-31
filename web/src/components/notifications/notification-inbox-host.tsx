import { matchesAction, type ShortcutEvent } from "@/lib/keymap";
import { useContext, useEffect } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useAtom, useSetAtom } from "jotai";
import { useNotificationsInbox } from "@/hooks/use-notifications-inbox";
import { hasBlockingOverlay, registerEscapeHandler, registerGlobalShortcut } from "@/lib/shortcut-registry";
import { CriticalAnnouncementBanner } from "./critical-announcement-banner";
import { NotificationInboxDrawer } from "./notification-inbox-drawer";
import {
  notificationInboxBadgeAtom,
  notificationInboxOpenAtom,
  notificationInboxTabAtom,
  toggleNotificationInboxAtom,
} from "./notifications-inbox-state";

export function isNotificationsInboxShortcut(event: ShortcutEvent): boolean {
  return matchesAction("notifications-inbox.toggle", event);
}

const INBOX = '[data-testid="notification-inbox-drawer"]';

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

  const inbox = useNotificationsInbox({
    initialDelayMs,
    announcementsUrl,
    loadChangelog: open && activeTab === "announcements",
  });

  useEffect(() => {
    setBadge(inbox.badge);
  }, [inbox.badge, setBadge]);

  useEffect(() => registerGlobalShortcut({
    actionId: "notifications-inbox.toggle",
    priority: 40,
    allowInOverlay: true,
    handler: () => {
      if (hasBlockingOverlay(INBOX)) return false;
      toggleInbox();
      return true;
    },
  }), [toggleInbox]);

  useEffect(() => {
    if (!open) return;
    return registerEscapeHandler({
      id: "notifications-inbox.escape",
      priority: 30,
      overlay: INBOX,
      allowInEditable: true,
      handler: () => {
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
 * the global slide-over Notification Center Drawer, and keyboard listeners.
 * Gracefully no-ops if rendered outside a `QueryClientProvider`.
 */
export function NotificationInboxHost(props: NotificationInboxHostProps) {
  const queryClient = useContext(QueryClientContext);
  if (!queryClient) return null;
  return <NotificationInboxHostInner {...props} />;
}
