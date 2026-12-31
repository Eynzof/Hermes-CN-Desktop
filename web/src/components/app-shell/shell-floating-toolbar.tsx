import { isMobileViewportAtom, sidebarCollapsedAtom } from "@/stores/sidebar-collapse";
import { ariaShortcut } from "@/lib/keymap";
import { SidebarToggle } from "./sidebar-toggle";
import { getShortcutHint } from "@/lib/shortcut-registry";
import { memo, useEffect, useRef } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import {
  ChatMuteIcon,
  ChatSearchIcon,
  UiBellIcon,
  UiBellRingIcon,
  UiMoonIcon,
  UiSunIcon,
} from "@hermes/icons";
import { useTheme } from "@hermes/shared-ui";
import { useCommandPalette } from "@/components/command-palette";
import {
  notificationInboxBadgeAtom,
  notificationInboxOpenAtom,
  toggleNotificationInboxAtom,
} from "@/components/notifications/notifications-inbox-state";
import { ProfileSelector } from "@/components/sidebar/profile-selector";
import { useNotificationControls } from "@/lib/notification-dnd";
import { HelpMenu } from "./help-menu";
import { useShellToolbarSlot } from "./shell-toolbar-slot-context";
import s from "./shell-floating-toolbar.module.css";

export interface ShellFloatingToolbarProps {
  onWidthChange?: (widthPx: number) => void;
}

function ShellFloatingToolbarInner({ onWidthChange }: ShellFloatingToolbarProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const slot = useShellToolbarSlot();
  const { config: themeConfig, update: updateTheme } = useTheme();
  const { openCommandPalette } = useCommandPalette();
  const inboxOpen = useAtomValue(notificationInboxOpenAtom);
  const inboxBadge = useAtomValue(notificationInboxBadgeAtom);
  const toggleInbox = useSetAtom(toggleNotificationInboxAtom);
  const dndControls = useNotificationControls();

  const isDarkTheme = themeConfig.theme === "dark-modern";
  const nextTheme = isDarkTheme ? "light-modern" : "dark-modern";
  const ThemeIcon = isDarkTheme ? UiSunIcon : UiMoonIcon;
  const themeToggleLabel = `切换到${isDarkTheme ? "浅色" : "深色"}模式`;
  const isMobileViewport = useAtomValue(isMobileViewportAtom);
  const collapsed = useAtomValue(sidebarCollapsedAtom);
  const searchShortcut = getShortcutHint("command-palette.toggle");
  const inboxShortcut = getShortcutHint("notifications-inbox.toggle");
  const urgentPulse = inboxBadge.badgeMode === "urgent" && !dndControls.dndActive;
  const urgentCountText = inboxBadge.urgentCount > 99 ? "99+" : String(inboxBadge.urgentCount);
  const bellLabel = dndControls.dndActive
    ? `通知中心（${dndControls.dndCountdownLabel}，${inboxShortcut}）`
    : inboxBadge.badgeMode === "urgent"
      ? `通知中心（${inboxBadge.urgentCount} 项待处理，${inboxShortcut}）`
      : inboxBadge.badgeMode === "dot"
        ? `通知中心（有未读动态，${inboxShortcut}）`
        : `通知中心 (${inboxShortcut})`;
  const BellIcon = dndControls.dndActive
    ? ChatMuteIcon
    : inboxBadge.badgeMode === "urgent"
      ? UiBellRingIcon
      : UiBellIcon;

  useEffect(() => {
    const el = rootRef.current;
    if (!el || !onWidthChange) return;
    const report = () => {
      const width = Math.ceil(el.getBoundingClientRect().width);
      if (width > 0) onWidthChange(width);
    };
    report();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(report);
    observer.observe(el);
    return () => observer.disconnect();
  }, [isMobileViewport, onWidthChange]);

  return (
    <div
      ref={rootRef}
      className={s.toolbarCluster}
      data-testid="shell-top-right-cluster"
      data-mobile-viewport={isMobileViewport ? "true" : undefined}
      data-no-drag
    >
      <div
        className={s.toolbar}
        data-testid="shell-floating-toolbar"
        role="toolbar"
        aria-label="全局快捷工具"
        data-no-drag
      >
        {collapsed && !isMobileViewport ? <SidebarToggle className={s.iconBtn} /> : null}
        {!isMobileViewport ? (
          <button
            type="button"
            className={s.iconBtn}
            data-testid="floating-command-palette-trigger"
            onClick={openCommandPalette}
            aria-keyshortcuts={ariaShortcut("command-palette.toggle")}
            title={`搜索命令、对话或文件 (${searchShortcut})`}
            aria-label={`搜索命令、对话或文件 (${searchShortcut})`}
            data-no-drag
          >
            <ChatSearchIcon size={16} aria-hidden="true" />
          </button>
        ) : null}

        <button
          type="button"
          className={`${s.iconBtn} ${s.bellBtn}`}
          data-testid="floating-notifications-trigger"
          data-state={inboxOpen ? "open" : undefined}
          data-badge-mode={inboxBadge.badgeMode}
          data-urgent-pulse={urgentPulse ? "true" : "false"}
          data-dnd={dndControls.dndActive ? "true" : "false"}
          onClick={toggleInbox}
          aria-keyshortcuts={ariaShortcut("notifications-inbox.toggle")}
          title={inboxOpen ? undefined : bellLabel}
          aria-label={bellLabel}
          aria-expanded={inboxOpen}
          aria-haspopup="dialog"
          data-no-drag
        >
          <BellIcon size={16} aria-hidden="true" />
          {inboxBadge.badgeMode === "urgent" && (
            <span
              className={s.urgentBadge}
              data-testid="floating-notifications-badge"
              aria-hidden="true"
            >
              {urgentCountText}
            </span>
          )}
          {inboxBadge.badgeMode === "dot" && (
            <span
              className={s.unreadDot}
              data-testid="floating-notifications-dot"
              aria-hidden="true"
            />
          )}
        </button>

        <span className={s.sep} aria-hidden="true" />

        <ProfileSelector variant="compact" />

        <span className={s.sep} aria-hidden="true" />

        {!isMobileViewport ? <HelpMenu triggerClassName={s.iconBtn} /> : null}

        <button
          type="button"
          className={s.iconBtn}
          data-testid="floating-theme-toggle"
          onClick={() => updateTheme({ theme: nextTheme })}
          title={themeToggleLabel}
          aria-label={themeToggleLabel}
          data-theme-mode={themeConfig.theme}
          data-no-drag
        >
          <ThemeIcon size={16} aria-hidden="true" />
        </button>
      </div>

      <div
        ref={slot?.setTrailingSlot}
        className={s.trailingSlot}
        data-testid="shell-floating-trailing-slot"
        data-no-drag
      />
    </div>
  );
}

export const ShellFloatingToolbar = memo(ShellFloatingToolbarInner);
ShellFloatingToolbar.displayName = "ShellFloatingToolbar";
