import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"8.5"}]];
const STROKES: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"8.5"}],["path",{"d":"m15.6 8.4-1.8 5.4-5.4 1.8 1.8-5.4 5.4-1.8Z","strokeWidth":1.35}],["circle",{"cx":"12","cy":"12","r":"0.8","fill":"currentColor","stroke":"none"}]];

export const NavGuideIcon = /* @__PURE__ */ createHermesIcon(
  "nav-guide",
  "NavGuideIcon",
  TONE,
  STROKES,
);
