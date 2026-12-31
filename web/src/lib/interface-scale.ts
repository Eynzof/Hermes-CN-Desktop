import { type createStore } from "jotai";
import { detectHostOS } from "./shortcut-keys";
import { matchesAction, zoomKey } from "./keymap";
import { isTerminalTarget, registerGlobalShortcut } from "./shortcut-registry";
import { DEFAULT_THEME_CONFIG, themeAtom, themeWriteAtom, SCALE_FACTORS, type ScaleVariant } from "@hermes/shared-ui";

export const interfaceScaleOptions = (Object.keys(SCALE_FACTORS) as ScaleVariant[]).map((value) => ({
  value,
  label: `${Math.round(SCALE_FACTORS[value] * 100)}%`,
}));

export function scaleForShortcut(event: KeyboardEvent, current: ScaleVariant, mac: boolean): ScaleVariant | undefined {
  if (event.defaultPrevented || !matchesAction("app.interface-scale", event, mac ? "macos" : "windows")) return;
  const key = zoomKey(event);
  if (key === "0") return DEFAULT_THEME_CONFIG.scale;
  const index = interfaceScaleOptions.findIndex((option) => option.value === current);
  switch (key) {
    case "=":
    case "+":
      return interfaceScaleOptions[index + 1]?.value ?? current;
    case "-":
      return interfaceScaleOptions[index - 1]?.value ?? current;
  }
}

export function registerInterfaceScaleShortcut(store: ReturnType<typeof createStore>) {
  return registerGlobalShortcut({
    actionId: "app.interface-scale", priority: 20, capture: true, allowInOverlay: true,
    handler: (event) => {
      if (isTerminalTarget(event.target)) return false;
      const current = store.get(themeAtom).scale;
      const scale = scaleForShortcut(event, current, detectHostOS() === "macos");
      if (scale === undefined) return false;
      event.stopPropagation();
      if (scale !== current) store.set(themeWriteAtom, { scale });
      return true;
    },
  });
}
