import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M12 5.2v13.6M5.2 12h13.6"}]];

export const CtrlPlusIcon = /* @__PURE__ */ createHermesIcon(
  "ctrl-plus",
  "CtrlPlusIcon",
  TONE,
  STROKES,
);
