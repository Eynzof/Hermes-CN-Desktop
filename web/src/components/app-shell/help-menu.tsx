import { shortcutCheatsheetOpenAtom } from "@/stores/sidebar-collapse";
import { getShortcutHint } from "@/lib/shortcut-registry";
import { useSetAtom } from "jotai";
import { useLocation, useNavigate } from "react-router-dom";
import {
  ChatPlayIcon,
  ChatSearchIcon,
  CtrlCloseIcon,
  DocChecklistIcon,
  ImChatTextIcon,
  NavExternalIcon,
  NavGuideIcon,
  SysHelpIcon,
  UiCommunityIcon,
} from "@hermes/icons";
import { DropdownMenu } from "@hermes/shared-ui";
import { useCommandPalette } from "@/components/command-palette";
import {
  enterDemoMode,
  exitDemoMode,
  normalizeDemoExitPath,
  useDemoModeSnapshot,
} from "@/demo/flag";
import { trackDemoModeEntryClick } from "@/lib/telemetry-hooks";
import { useAboutConfig } from "@/hooks/use-about-config";
import { useCommunityFeed } from "@/hooks/use-community-feed";
import { resolveBugFeedbackUrl } from "@/lib/about-config";
import { openExternalUrl } from "@/lib/external-links";
import { canGiveFeedback } from "@/lib/feedback";
import {
  getPlatformShortcuts,
  restoreOnboardingChecklist,
} from "@/lib/onboarding-state";
import { detectHostOS } from "@/lib/runtime";
import { openFeedback, openMyFeedback } from "@/stores/feedback";
import s from "./help-menu.module.css";

export interface HelpMenuProps {
  triggerClassName?: string;
}

export function HelpMenu({ triggerClassName }: HelpMenuProps) {
  const navigate = useNavigate();
  const showShortcuts = useSetAtom(shortcutCheatsheetOpenAtom);
  const location = useLocation();
  const demoSnapshot = useDemoModeSnapshot();
  const { openCommandPalette } = useCommandPalette();
  const community = useCommunityFeed();
  const aboutConfig = useAboutConfig();
  const bugFeedbackUrl = resolveBugFeedbackUrl(aboutConfig);
  const shortcuts = getPlatformShortcuts(detectHostOS());

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className={triggerClassName}
          aria-label="帮助与新手指南"
          data-testid="topbar-help-trigger"
          data-no-drag
        >
          <SysHelpIcon size={16} />
        </button>
      </DropdownMenu.Trigger>

      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={8}
          className={s.menuContent}
          data-testid="topbar-help-menu"
        >
          <div className={s.menuHead}>
            <span className={s.menuHeadLabel}>帮助与指南</span>
          </div>

          <DropdownMenu.Item
            className={s.menuItem}
            onSelect={() => navigate("/guide?replay=1")}
          >
            <NavGuideIcon size={16} aria-hidden="true" />
            <span className={s.menuItemLabel}>重温 3 步新手指南</span>
          </DropdownMenu.Item>

          {demoSnapshot.active ? (
            <DropdownMenu.Item
              className={s.menuItem}
              data-testid="help-menu-exit-demo"
              onSelect={() => void exitDemoMode({ navigate })}
            >
              <CtrlCloseIcon size={16} aria-hidden="true" />
              <span className={s.menuItemLabel}>退出演示模式</span>
            </DropdownMenu.Item>
          ) : (
            <DropdownMenu.Item
              className={s.menuItem}
              data-testid="help-menu-enter-demo"
              disabled={demoSnapshot.entering}
              onSelect={() => {
                if (demoSnapshot.entering) return;
                trackDemoModeEntryClick();
                void enterDemoMode({
                  returnPath: normalizeDemoExitPath(
                    `${location.pathname}${location.search}${location.hash}`,
                  ),
                  navigate,
                });
              }}
            >
              <ChatPlayIcon size={16} aria-hidden="true" />
              <span className={s.menuItemLabel}>
                {demoSnapshot.entering ? "正在进入演示模式…" : "体验演示模式"}
              </span>
            </DropdownMenu.Item>
          )}

          <DropdownMenu.Item
            className={s.menuItem}
            onSelect={() => {
              restoreOnboardingChecklist();
              navigate("/");
            }}
          >
            <DocChecklistIcon size={16} aria-hidden="true" />
            <span className={s.menuItemLabel}>恢复首页上手清单</span>
          </DropdownMenu.Item>

          <DropdownMenu.Item
            className={s.menuItem}
            onSelect={() => openCommandPalette()}
          >
            <ChatSearchIcon size={16} aria-hidden="true" />
            <span className={s.menuItemLabel}>快捷操作与指令速查</span>
            <DropdownMenu.Shortcut className={s.menuShortcut}>
              {shortcuts.search}
            </DropdownMenu.Shortcut>
          </DropdownMenu.Item>

          <DropdownMenu.Item className={s.menuItem} onSelect={() => showShortcuts(true)}>
            <DocChecklistIcon size={16} aria-hidden="true" />
            <span className={s.menuItemLabel}>快捷键速查表</span>
            <DropdownMenu.Shortcut className={s.menuShortcut}>
              {getShortcutHint("nav.shortcuts-cheatsheet")}
            </DropdownMenu.Shortcut>
          </DropdownMenu.Item>

          <DropdownMenu.Separator />

          {canGiveFeedback() && (
            <>
              <DropdownMenu.Item className={s.menuItem} onSelect={() => openFeedback()}>
                <ImChatTextIcon size={16} aria-hidden="true" />
                <span className={s.menuItemLabel}>反馈问题</span>
              </DropdownMenu.Item>
              <DropdownMenu.Item className={s.menuItem} onSelect={openMyFeedback}>
                <DocChecklistIcon size={16} aria-hidden="true" />
                <span className={s.menuItemLabel}>查看进度 · 我的反馈</span>
              </DropdownMenu.Item>
            </>
          )}
          {bugFeedbackUrl ? (
            <DropdownMenu.Item
              className={s.menuItem}
              data-testid="help-menu-bug-feedback"
              onSelect={() => void openExternalUrl(bugFeedbackUrl)}
            >
              <ImChatTextIcon size={16} aria-hidden="true" />
              <span className={s.menuItemLabel}>{canGiveFeedback() ? "其他反馈渠道" : "问题反馈"}</span>
              <NavExternalIcon size={12} className={s.externalIcon} aria-hidden="true" />
            </DropdownMenu.Item>
          ) : null}

          <DropdownMenu.Item
            className={s.menuItem}
            onSelect={() => void openExternalUrl(community.groupsPageUrl)}
          >
            <UiCommunityIcon size={16} aria-hidden="true" />
            <span className={s.menuItemLabel}>中文社区交流群</span>
            <NavExternalIcon size={12} className={s.externalIcon} aria-hidden="true" />
          </DropdownMenu.Item>

          <p className={s.menuFooter}>
            也可按 {shortcuts.search} 搜“新手指南”或在「高级 → 关于」打开。
          </p>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
