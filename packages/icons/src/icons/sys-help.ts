import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"8.5"}]];
const STROKES: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"8.5"}],["path",{"d":"M9.6 9.4a2.5 2.5 0 0 1 4.7.8c0 1.5-2.3 2-2.3 3.3","strokeWidth":1.45}],["circle",{"cx":"12","cy":"16.4","r":"0.85","fill":"currentColor","stroke":"none"}]];

export const SysHelpIcon = /* @__PURE__ */ createHermesIcon(
  "sys-help",
  "SysHelpIcon",
  TONE,
  STROKES,
);
