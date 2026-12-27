import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"4","y":"4","width":"16","height":"16","rx":"2.6"}]];
const STROKES: readonly IconNodeElement[] = [["rect",{"x":"4","y":"4","width":"16","height":"16","rx":"2.6"}],["path",{"d":"m8.4 12.2 2.4 2.4 4.8-5.2","strokeWidth":1.5}]];

export const CtrlCheckboxIcon = /* @__PURE__ */ createHermesIcon(
  "ctrl-checkbox",
  "CtrlCheckboxIcon",
  TONE,
  STROKES,
);
