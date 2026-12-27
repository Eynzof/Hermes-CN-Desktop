import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [];
const STROKES: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"8.2","opacity":0.18,"strokeWidth":1.5}],["path",{"d":"M12 3.8a8.2 8.2 0 0 1 7.8 10.7","strokeWidth":1.6}]];

export const CtrlSpinnerIcon = /* @__PURE__ */ createHermesIcon(
  "ctrl-spinner",
  "CtrlSpinnerIcon",
  TONE,
  STROKES,
);
