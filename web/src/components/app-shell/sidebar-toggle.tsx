import { useAtomValue, useSetAtom } from "jotai";
import { ChatSidebarCloseIcon, ChatSidebarOpenIcon } from "@hermes/icons";
import { ariaShortcut } from "@/lib/keymap";
import { getShortcutHint } from "@/lib/shortcut-registry";
import { sidebarCollapsedAtom, toggleSidebarCollapsedAtom } from "@/stores/sidebar-collapse";

export function SidebarToggle({ className }: { className: string }) {
  const collapsed = useAtomValue(sidebarCollapsedAtom);
  const toggle = useSetAtom(toggleSidebarCollapsedAtom);
  const label = collapsed ? "展开侧边栏" : "折叠侧边栏";
  const Icon = collapsed ? ChatSidebarOpenIcon : ChatSidebarCloseIcon;
  return (
    <button
      type="button" className={className} onClick={() => toggle()}
      aria-label={label} aria-expanded={!collapsed} aria-controls="app-sidebar"
      aria-keyshortcuts={ariaShortcut("panel.sidebar-toggle")}
      title={label + "（" + getShortcutHint("panel.sidebar-toggle") + "）"}
      data-no-drag
    >
      <Icon size={16} aria-hidden="true" />
    </button>
  );
}
