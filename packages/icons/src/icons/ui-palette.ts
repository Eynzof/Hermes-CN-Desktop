import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M12 3.8a8.2 8.2 0 1 0 0 16.4h1.3a1.9 1.9 0 0 0 1.4-3.2 1.8 1.8 0 0 1 1.3-3h1.6a2.6 2.6 0 0 0 2.6-2.6A7.6 7.6 0 0 0 12 3.8Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M12 3.8a8.2 8.2 0 1 0 0 16.4h1.3a1.9 1.9 0 0 0 1.4-3.2 1.8 1.8 0 0 1 1.3-3h1.6a2.6 2.6 0 0 0 2.6-2.6A7.6 7.6 0 0 0 12 3.8Z"}],["circle",{"cx":"8.2","cy":"10.2","r":"1","fill":"currentColor","stroke":"none"}],["circle",{"cx":"11.6","cy":"7.8","r":"1","fill":"currentColor","stroke":"none"}],["circle",{"cx":"15.6","cy":"9.4","r":"1","fill":"currentColor","stroke":"none"}]];

export const UiPaletteIcon = /* @__PURE__ */ createHermesIcon(
  "ui-palette",
  "UiPaletteIcon",
  TONE,
  STROKES,
);
