import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M4.4 11.8a7.8 7.8 0 1 0 2.3-5.3L4.4 8.8"}],["path",{"d":"M4.4 4.8v4h4"}]];

export const ImResetIcon = /* @__PURE__ */ createHermesIcon(
  "im-reset",
  "ImResetIcon",
  TONE,
  STROKES,
);
