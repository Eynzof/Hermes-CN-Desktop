import { type MouseEvent } from "react";
import { useLocation } from "react-router-dom";
import { useAtom, useAtomValue } from "jotai";
import { Moon, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Search, Sun } from "lucide-react";
import { useTheme } from "@hermes/shared-ui";
import { useCommandPalette } from "@/components/command-palette";
import { ProfileSelector } from "@/components/sidebar/profile-selector";
import { CommunityMark } from "@/components/brand/community-mark";
import { DESKTOP_VERSION, versionLabel } from "@/lib/build-info";
import { openExternalUrl } from "@/lib/external-links";
import { appSidebarVisibleAtom } from "@/stores/ui";
import { railItemFor } from "./rail-items";
import { rightPanelLabelAtom, rightPanelOpenAtom } from "./shell-state";
import { SoftwareUpdateStatus } from "./software-update-status";
import s from "./app-top-bar.module.css";

const DESKTOP_VERSION_PARAM = versionLabel(DESKTOP_VERSION);
const BRAND_URL = `https://hermesagent.org.cn?source=cn_desktop&version=${encodeURIComponent(DESKTOP_VERSION_PARAM)}`;
const DARK_THEMES = ["dark", "dark-modern", "dracula", "catppuccin-mocha"];

/** 顶栏：左边品牌标记 + 侧栏开关 + 当前分区标题，右边一组图标按钮。 */
export function AppTopBar() {
  const location = useLocation();
  const [sidebarVisible, setSidebarVisible] = useAtom(appSidebarVisibleAtom);
  const [rightPanelOpen, setRightPanelOpen] = useAtom(rightPanelOpenAtom);
  const rightPanelLabel = useAtomValue(rightPanelLabelAtom);
  const { config: themeConfig, update: updateTheme } = useTheme();
  const { openCommandPalette } = useCommandPalette();

  const title = railItemFor(location.pathname)?.label ?? "Hermes Agent";
  const isDarkTheme = DARK_THEMES.includes(themeConfig.theme);
  const ThemeIcon = isDarkTheme ? Sun : Moon;
  const themeToggleLabel = `切换到${isDarkTheme ? "浅色" : "深色"}模式`;
  const sidebarToggleLabel = sidebarVisible ? "隐藏左侧边栏" : "显示左侧边栏";
  const SidebarIcon = sidebarVisible ? PanelLeftClose : PanelLeftOpen;
  const rightPanelToggleLabel = rightPanelLabel ? `${rightPanelOpen ? "收起" : "展开"}${rightPanelLabel}` : "";
  const RightPanelIcon = rightPanelOpen ? PanelRightClose : PanelRightOpen;

  const openBrandSite = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    void openExternalUrl(BRAND_URL);
  };

  return (
    <header className={s.topbar} data-window-drag data-tauri-drag-region="deep">
      <a
        className={s.brand}
        aria-label="打开 Hermes Agent 中文社区官网"
        href={BRAND_URL}
        target="_blank"
        rel="noopener noreferrer"
        title="Hermes Agent 中文社区桌面版 · hermesagent.org.cn"
        onClick={openBrandSite}
        data-no-drag
      >
        <CommunityMark className={s.brandMark} width={24} />
      </a>

      <div className={s.lead}>
        <button
          type="button"
          className={s.iconBtn}
          aria-label={sidebarToggleLabel}
          aria-controls="app-sidebar"
          aria-expanded={sidebarVisible}
          title={sidebarToggleLabel}
          onClick={() => setSidebarVisible(!sidebarVisible)}
          data-no-drag
        >
          <SidebarIcon size={16} aria-hidden="true" />
        </button>
        <span className={s.title}>{title}</span>
      </div>

      <div className={s.actions}>
        <SoftwareUpdateStatus variant="badge" />
        <button
          type="button"
          className={s.iconBtn}
          aria-label="搜索命令、对话或文件"
          title="搜索命令、对话或文件（⌘K）"
          aria-keyshortcuts="Meta+K Control+K"
          onClick={openCommandPalette}
          data-no-drag
        >
          <Search size={16} aria-hidden="true" />
        </button>
        <ProfileSelector variant="topbar" />
        <button
          type="button"
          className={s.iconBtn}
          onClick={() => updateTheme({ theme: isDarkTheme ? "light-modern" : "dark-modern" })}
          title={themeToggleLabel}
          aria-label={themeToggleLabel}
          data-theme-mode={themeConfig.theme}
          data-no-drag
        >
          <ThemeIcon size={16} aria-hidden="true" />
        </button>
        {rightPanelLabel ? (
          <button
            type="button"
            className={s.iconBtn}
            aria-label={rightPanelToggleLabel}
            aria-controls="app-right-panel"
            aria-expanded={rightPanelOpen}
            title={rightPanelToggleLabel}
            onClick={() => setRightPanelOpen(!rightPanelOpen)}
            data-no-drag
          >
            <RightPanelIcon size={16} aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </header>
  );
}
