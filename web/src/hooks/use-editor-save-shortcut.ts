import { useKeyAction } from "./use-key-action";

export function useEditorSaveShortcut(save: () => unknown, enabled = true) {
  useKeyAction("editor.save", () => { void save(); return true; }, enabled);
}
