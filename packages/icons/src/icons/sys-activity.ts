import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M3 12.5h3.8l2.2-6.8 3.8 12.6 2.8-8.2 1.8 2.4H21"}]];

export const SysActivityIcon = /* @__PURE__ */ createHermesIcon(
  "sys-activity",
  "SysActivityIcon",
  TONE,
  STROKES,
);
