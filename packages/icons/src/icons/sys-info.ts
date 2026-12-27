import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"8.5"}]];
const STROKES: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"8.5"}],["path",{"d":"M12 11.2v4.6","strokeWidth":1.5}],["circle",{"cx":"12","cy":"8.2","r":"0.9","fill":"currentColor","stroke":"none"}]];

export const SysInfoIcon = /* @__PURE__ */ createHermesIcon(
  "sys-info",
  "SysInfoIcon",
  TONE,
  STROKES,
);
