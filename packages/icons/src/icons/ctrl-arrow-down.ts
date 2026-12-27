import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M12 5v14m0 0-5.2-5.2M12 19l5.2-5.2"}]];

export const CtrlArrowDownIcon = /* @__PURE__ */ createHermesIcon(
  "ctrl-arrow-down",
  "CtrlArrowDownIcon",
  TONE,
  STROKES,
);
