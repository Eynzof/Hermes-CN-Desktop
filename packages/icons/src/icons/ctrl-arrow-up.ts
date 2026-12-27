import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M12 19V5m0 0-5.2 5.2M12 5l5.2 5.2"}]];

export const CtrlArrowUpIcon = /* @__PURE__ */ createHermesIcon(
  "ctrl-arrow-up",
  "CtrlArrowUpIcon",
  TONE,
  STROKES,
);
