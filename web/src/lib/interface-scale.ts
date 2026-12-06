import { DEFAULT_THEME_CONFIG, SCALE_FACTORS, type ScaleVariant } from "@hermes/shared-ui";

export const interfaceScaleOptions = (Object.keys(SCALE_FACTORS) as ScaleVariant[]).map((value) => ({
  value,
  label: `${Math.round(SCALE_FACTORS[value] * 100)}%`,
}));

export function scaleForShortcut(event: KeyboardEvent, current: ScaleVariant, mac: boolean): ScaleVariant | undefined {
  if (event.defaultPrevented || event.isComposing || event.altKey) return;
  if (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) return;
  if (event.shiftKey && event.key !== "+") return;

  if (event.key === "0") return DEFAULT_THEME_CONFIG.scale;
  const index = interfaceScaleOptions.findIndex((option) => option.value === current);
  switch (event.key) {
    case "=":
    case "+":
      return interfaceScaleOptions[index + 1]?.value ?? current;
    case "-":
      return interfaceScaleOptions[index - 1]?.value ?? current;
  }
}
