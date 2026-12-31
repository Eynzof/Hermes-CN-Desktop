import { useEffect, type Dispatch, type RefObject, type SetStateAction } from "react";
import { getKeyAction, type KeyActionId } from "@/lib/keymap";
import { runtime } from "@/lib/runtime";
import { getShortcutHint, registerEscapeHandler, registerGlobalShortcut } from "@/lib/shortcut-registry";
import s from "./command-palette.module.css";

export function PaletteShortcut({ id }: { id: KeyActionId }) {
  if (getKeyAction(id)?.desktopOnly && runtime.platform !== "tauri") return null;
  return <kbd className={s.shortcut}>{getShortcutHint(id)}</kbd>;
}

export function usePaletteShortcuts(
  open: boolean, setOpen: Dispatch<SetStateAction<boolean>>, escapeHandler: RefObject<(() => boolean) | null>,
) {
  useEffect(() => {
    const unbind = (["command-palette.toggle", "command-palette.alternate"] as const).map((actionId) =>
      registerGlobalShortcut({
        actionId, priority: 100, allowInOverlay: open,
        handler: () => { setOpen((current) => !current); return true; },
      }),
    );
    if (open) unbind.push(registerEscapeHandler({
      id: "command-palette.escape", priority: 100, allowInEditable: true,
      overlay: '[data-command-palette="true"]',
      handler: () => {
        if (!escapeHandler.current?.()) setOpen(false);
        return true;
      },
    }));
    return () => unbind.forEach((dispose) => dispose());
  }, [escapeHandler, open, setOpen]);
}
