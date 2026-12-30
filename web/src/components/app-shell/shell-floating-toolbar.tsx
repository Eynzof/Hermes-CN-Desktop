import { useEffect, useRef } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { useNavigate } from "react-router-dom";
import {
  AiTerminalIcon,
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
import { detectHostOS } from "@/lib/runtime";
import {
  closeTerminalDockAtom,
  consoleRouteActiveAtom,
  terminalAliveCountAtom,
  terminalVisibleAtom,
  toggleTerminalDockAtom,
} from "@/stores/terminal";
import { HelpMenu } from "./help-menu";
import { useShellToolbarSlot } from "./shell-toolbar-slot-context";
import s from "./shell-floating-toolbar.module.css";

export interface ShellFloatingToolbarProps {
  onWidthChange?: (widthPx: number) => void;
}

export function ShellFloatingToolbar({ onWidthChange }: ShellFloatingToolbarProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const slot = useShellToolbarSlot();
  const { config: themeConfig, update: updateTheme } = useTheme();
  const { openCommandPalette } = useCommandPalette();
  const inboxOpen = useAtomValue(notificationInboxOpenAtom);
  const inboxBadge = useAtomValue(notificationInboxBadgeAtom);
  const toggleInbox = useSetAtom(toggleNotificationInboxAtom);
  const navigate = useNavigate();
  const consoleRouteActive = useAtomValue(consoleRouteActiveAtom);
  const terminalVisible = useAtomValue(terminalVisibleAtom);
  const terminalAliveCount = useAtomValue(terminalAliveCountAtom);
  const toggleTerminalDock = useSetAtom(toggleTerminalDockAtom);
  const closeTerminalDock = useSetAtom(closeTerminalDockAtom);
  const handleTerminalToggle = () => {
    if (consoleRouteActive) {
      closeTerminalDock();
      navigate("/");
      return;
    }
    toggleTerminalDock();
  };
  const dndControls = useNotificationControls();

  const isDarkTheme = themeConfig.theme === "dark-modern";
  const nextTheme = isDarkTheme ? "light-modern" : "dark-modern";
  const ThemeIcon = isDarkTheme ? UiSunIcon : UiMoonIcon;
  const themeToggleLabel = `切换到${isDarkTheme ? "浅色" : "深色"}模式`;
  const isMac = detectHostOS() === "macos";
  const searchShortcut = isMac ? "⌘K" : "Ctrl+K";
  const inboxShortcut = isMac ? "⌘⇧I" : "Ctrl+Shift+I";
  const urgentPulse = inboxBadge.badgeMode === "urgent" && !dndControls.dndActive;
  const urgentCountText = inboxBadge.urgentCount > 99 ? "99+" : String(inboxBadge.urgentCount);
  const bellLabel = dndControls.dndActive
    ? `通知中心（${dndControls.dndCountdownLabel}，${inboxShortcut}）`
    : inboxBadge.badgeMode === "urgent"
      ? `通知中心（${inboxBadge.urgentCount} 项待处理，${inboxShortcut}）`
      : inboxBadge.badgeMode === "dot"
        ? `通知中心（有未读动态，${inboxShortcut}）`
        : `通知中心 (${inboxShortcut})`;
  const terminalLabel =
    terminalAliveCount > 0
      ? `内置终端（${terminalAliveCount} 个运行中，Ctrl+\`）`
      : "内置终端 (Ctrl+`)";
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
  }, [onWidthChange]);

  return (
    <div
      ref={rootRef}
      className={s.toolbarCluster}
      data-testid="shell-top-right-cluster"
      data-no-drag
    >
      <div
        className={s.toolbar}
        data-testid="shell-floating-toolbar"
        role="toolbar"
        aria-label="全局快捷工具"
        data-no-drag
      >
        <button
          type="button"
          className={s.iconBtn}
          data-testid="floating-command-palette-trigger"
          onClick={openCommandPalette}
          title={`搜索命令、对话或文件 (${searchShortcut})`}
          aria-label={`搜索命令、对话或文件 (${searchShortcut})`}
          data-no-drag
        >
          <ChatSearchIcon size={16} aria-hidden="true" />
        </button>

        <button
          type="button"
          className={`${s.iconBtn} ${s.bellBtn}`}
          data-testid="floating-terminal-trigger"
          data-state={terminalVisible ? "open" : undefined}
          data-running={terminalAliveCount > 0 ? "true" : "false"}
          onClick={handleTerminalToggle}
          title={terminalLabel}
          aria-label={terminalLabel}
          aria-pressed={terminalVisible}
          data-no-drag
        >
          <AiTerminalIcon size={16} aria-hidden="true" />
          {terminalAliveCount > 0 ? (
            <span
              className={s.unreadDot}
              style={{
                background: "var(--h-ok-dot)",
                width: 4,
                height: 4,
                top: 4,
                right: 4,
              }}
              data-testid="floating-terminal-running-dot"
              aria-hidden="true"
            />
          ) : null}
        </button>

        <button
          type="button"
          className={`${s.iconBtn} ${s.bellBtn}`}
          data-testid="floating-notifications-trigger"
          data-state={inboxOpen ? "open" : undefined}
          data-badge-mode={inboxBadge.badgeMode}
          data-urgent-pulse={urgentPulse ? "true" : "false"}
          data-dnd={dndControls.dndActive ? "true" : "false"}
          onClick={toggleInbox}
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

        <HelpMenu triggerClassName={s.iconBtn} />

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
