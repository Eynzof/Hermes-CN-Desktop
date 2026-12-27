import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["circle",{"cx":"12.5","cy":"12","r":"7.5"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M4.5 12a8 8 0 1 0 2.1-5.4L4.5 8.8"}],["path",{"d":"M4.5 4.8v4h4"}],["path",{"d":"M12.5 8.2V12l2.6 1.8","strokeWidth":1.35}]];

export const NavHistoryIcon = /* @__PURE__ */ createHermesIcon(
  "nav-history",
  "NavHistoryIcon",
  TONE,
  STROKES,
);
