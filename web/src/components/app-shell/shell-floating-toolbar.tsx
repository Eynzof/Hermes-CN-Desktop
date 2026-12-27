import { useEffect, useRef } from "react";
import { ChatSearchIcon, UiMoonIcon, UiSunIcon } from "@hermes/icons";
import { useTheme } from "@hermes/shared-ui";
import { useCommandPalette } from "@/components/command-palette";
import { ProfileSelector } from "@/components/sidebar/profile-selector";
import { detectHostOS } from "@/lib/runtime";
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

  const isDarkTheme = ["dark", "dark-modern", "dracula", "catppuccin-mocha"].includes(
    themeConfig.theme,
  );
  const nextTheme = isDarkTheme ? "light-modern" : "dark-modern";
  const ThemeIcon = isDarkTheme ? UiSunIcon : UiMoonIcon;
  const themeToggleLabel = `切换到${isDarkTheme ? "浅色" : "深色"}模式`;
  const searchShortcut = detectHostOS() === "macos" ? "⌘K" : "Ctrl+K";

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
