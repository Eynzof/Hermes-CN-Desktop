import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M4.5 8.5h15m0 0-3.2-3.2M19.5 8.5l-3.2 3.2"}],["path",{"d":"M19.5 15.5h-15m0 0 3.2-3.2M4.5 15.5l3.2 3.2"}]];

export const CtrlSwapIcon = /* @__PURE__ */ createHermesIcon(
  "ctrl-swap",
  "CtrlSwapIcon",
  TONE,
  STROKES,
);
