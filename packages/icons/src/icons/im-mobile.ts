import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"6.5","y":"3.2","width":"11","height":"17.6","rx":"2.4"}]];
const STROKES: readonly IconNodeElement[] = [["rect",{"x":"6.5","y":"3.2","width":"11","height":"17.6","rx":"2.4"}],["path",{"d":"M10.4 17.6h3.2","strokeWidth":1.4}]];

export const ImMobileIcon = /* @__PURE__ */ createHermesIcon(
  "im-mobile",
  "ImMobileIcon",
  TONE,
  STROKES,
);
