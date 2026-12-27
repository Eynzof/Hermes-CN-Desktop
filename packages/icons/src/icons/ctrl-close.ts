import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"m6.2 6.2 11.6 11.6M17.8 6.2 6.2 17.8"}]];

export const CtrlCloseIcon = /* @__PURE__ */ createHermesIcon(
  "ctrl-close",
  "CtrlCloseIcon",
  TONE,
  STROKES,
);
