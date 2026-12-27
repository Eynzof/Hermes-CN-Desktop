import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"4"}]];
const STROKES: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"4"}],["path",{"d":"M12 3.2v2M12 18.8v2M3.2 12h2M18.8 12h2M5.8 5.8l1.4 1.4M16.8 16.8l1.4 1.4M18.2 5.8l-1.4 1.4M7.2 16.8l-1.4 1.4","strokeWidth":1.4}]];

export const UiSunIcon = /* @__PURE__ */ createHermesIcon(
  "ui-sun",
  "UiSunIcon",
  TONE,
  STROKES,
);
