import { useAtomValue, useSetAtom } from "jotai";
import { ChatSidebarCloseIcon, ChatSidebarOpenIcon } from "@hermes/icons";
import { ariaShortcut } from "@/lib/keymap";
import { getShortcutHint } from "@/lib/shortcut-registry";
import {
  isMobileViewportAtom,
  mobileDrawerOpenAtom,
  sidebarCollapsedAtom,
  toggleMobileDrawerOpenAtom,
  toggleSidebarCollapsedAtom,
} from "@/stores/sidebar-collapse";

export function SidebarToggle({ className }: { className: string }) {
  const isMobileViewport = useAtomValue(isMobileViewportAtom);
  const collapsed = useAtomValue(sidebarCollapsedAtom);
  const mobileDrawerOpen = useAtomValue(mobileDrawerOpenAtom);
  const toggleDesktop = useSetAtom(toggleSidebarCollapsedAtom);
  const toggleMobile = useSetAtom(toggleMobileDrawerOpenAtom);

  const isExpanded = isMobileViewport ? mobileDrawerOpen : !collapsed;
  const label = isMobileViewport
    ? mobileDrawerOpen
      ? "收起导航抽屉"
      : "展开导航抽屉"
    : collapsed
      ? "展开侧边栏"
      : "折叠侧边栏";
  const Icon = isExpanded ? ChatSidebarCloseIcon : ChatSidebarOpenIcon;
  const title = isMobileViewport
    ? label
    : label + "（" + getShortcutHint("panel.sidebar-toggle") + "）";

  return (
    <button
      type="button"
      className={className}
      onClick={() => (isMobileViewport ? toggleMobile() : toggleDesktop())}
      aria-label={label}
      aria-expanded={isExpanded}
      aria-controls="app-sidebar"
      aria-keyshortcuts={isMobileViewport ? undefined : ariaShortcut("panel.sidebar-toggle")}
      title={title}
      data-no-drag
    >
      <Icon size={16} aria-hidden="true" />
    </button>
  );
}
