import { useEffect, type MouseEvent } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { ChatSearchIcon, UiMoonIcon, UiSunIcon } from "@hermes/icons";
import { useTheme } from "@hermes/shared-ui";
import { useCommandPalette } from "@/components/command-palette";
import { ProfileSelector } from "@/components/sidebar/profile-selector";
import { HermesLogoMark } from "@/components/brand/hermes-logo-mark";
import { DESKTOP_VERSION, versionLabel } from "@/lib/build-info";
import { openExternalUrl } from "@/lib/external-links";
import { preloadRoute } from "@/lib/route-preload";
import { detectHostOS, runtime } from "@/lib/runtime";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useMemoryPendingSummary } from "@/hooks/use-memory-pending";
import { TOP_TABS, rememberTopTabPath, topTabDestination } from "./use-active-top-tab";
import { HelpMenu } from "./help-menu";
import s from "./app-top-bar.module.css";

const DESKTOP_VERSION_PARAM = versionLabel(DESKTOP_VERSION);
const BRAND_URL = `https://hermesagent.org.cn?source=cn_desktop&version=${encodeURIComponent(DESKTOP_VERSION_PARAM)}`;
export function AppTopBar() {
  const navigate = useNavigate();
  const location = useLocation();
  const activeProfile = useActiveProfileName();
  const pendingMemorySummary = useMemoryPendingSummary();
  const pendingMemoryCount = pendingMemorySummary.data?.pendingCount ?? 0;
  useEffect(() => {
    rememberTopTabPath(activeProfile, `${location.pathname}${location.search}`);
  }, [activeProfile, location.pathname, location.search]);
  const { config: themeConfig, update: updateTheme } = useTheme();
  const { openCommandPalette } = useCommandPalette();
  const isDarkTheme = ["dark", "dark-modern", "dracula", "catppuccin-mocha"].includes(themeConfig.theme);
  const nextTheme = isDarkTheme ? "light-modern" : "dark-modern";
  const ThemeIcon =
    isDarkTheme ? UiSunIcon : UiMoonIcon;
  const themeToggleLabel = `切换到${isDarkTheme ? "浅色" : "深色"}模式`;
  const searchShortcutLabel = detectHostOS() === "macos" ? "⌘ K" : "Ctrl K";
  const openBrandSite = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    void openExternalUrl(BRAND_URL);
  };

  // Explicit Tauri v2 window drag & double-click maximize handler for macOS
  // unified overlay titlebar. We omit `data-tauri-drag-region` on `<header>` so
  // Tauri's document-level handler never double-fires `toggleMaximize()`.
  const onTopBarMouseDown = (event: MouseEvent<HTMLElement>) => {
    if (runtime.platform !== "tauri" || event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (
      target?.closest(
        'a, button, input, textarea, select, [role="button"], [role="combobox"], [role="tab"], [data-no-drag]',
      )
    ) {
      return;
    }
    if (event.detail === 2) {
      void import("@tauri-apps/api/window")
        .then(({ getCurrentWindow }) => getCurrentWindow().toggleMaximize())
        .catch(() => {});
      return;
    }
    void import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) => getCurrentWindow().startDragging())
      .catch(() => {});
  };

  return (
    <header
      className={s.topbar}
      data-window-drag
      onMouseDown={onTopBarMouseDown}
    >
      <a
        className={s.brand}
        aria-label="打开 Hermes Agent 中文社区官网"
        href={BRAND_URL}
        target="_blank"
        rel="noopener noreferrer"
        title="打开 Hermes Agent 中文社区官网"
        onClick={openBrandSite}
        data-no-drag
      >
        <HermesLogoMark className={s.brandMark} size={32} />
        <span className={s.brandText}>
          <span className={s.wordmark}>Hermes Agent</span>
          <span className={s.brandMeta}>
            <span className={s.edition}>中文社区版</span>
            <span className={s.metaDot} aria-hidden="true">·</span>
            <span className={s.site}>hermesagent.org.cn</span>
          </span>
        </span>
      </a>

      <nav className={s.nav} aria-label="主导航">
        {TOP_TABS.map((tab) => {
          const TabIcon = tab.icon;
          const active = tab.matches(location.pathname);
          return (
            <a
              key={tab.id}
              href={tab.href}
              className={s.navLink}
              data-top-tab={tab.id}
              data-active={active ? "true" : undefined}
              onMouseEnter={() => preloadRoute(topTabDestination(activeProfile, tab, location.pathname))}
              onFocus={() => preloadRoute(topTabDestination(activeProfile, tab, location.pathname))}
              onClick={(e) => {
                e.preventDefault();
                navigate(topTabDestination(activeProfile, tab, location.pathname));
              }}
            >
              <span className={s.navNum}>{tab.num}</span>
              <span className={s.navIcon} aria-hidden="true">
                <TabIcon size={16} />
              </span>
              <span className={s.navLabel}>{tab.label}</span>
              {tab.id === "hermesMemory" && pendingMemoryCount > 0 ? (
                <span
                  className={s.navBadge}
                  data-testid="nav-memory-pending-badge"
                  aria-label={`${pendingMemoryCount} 条待审记忆`}
                  title={`有 ${pendingMemoryCount} 条待审记忆变更`}
                >
                  {pendingMemoryCount > 99 ? "99+" : pendingMemoryCount}
                </span>
              ) : null}
            </a>
          );
        })}
      </nav>

      <button
        type="button"
        className={s.search}
        onClick={openCommandPalette}
        title="搜索命令、对话或文件"
        data-no-drag
      >
        <ChatSearchIcon size={12} />
        <span>搜索命令、对话或文件…</span>
        <span className={s.searchKbd}>{searchShortcutLabel}</span>
      </button>

      <div className={s.actions}>
        <ProfileSelector variant="topbar" />
        <HelpMenu triggerClassName={s.iconBtn} />
        <button
          type="button"
          className={s.iconBtn}
          onClick={() => updateTheme({ theme: nextTheme })}
          title={themeToggleLabel}
          aria-label={themeToggleLabel}
          data-theme-mode={themeConfig.theme}
        >
          <ThemeIcon size={16} />
        </button>
      </div>
    </header>
  );
}
