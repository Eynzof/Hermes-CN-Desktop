import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M10.5 4.8a1.7 1.7 0 0 1 3 0l7 12.2a1.7 1.7 0 0 1-1.5 2.5H5a1.7 1.7 0 0 1-1.5-2.5l7-12.2Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M10.5 4.8a1.7 1.7 0 0 1 3 0l7 12.2a1.7 1.7 0 0 1-1.5 2.5H5a1.7 1.7 0 0 1-1.5-2.5l7-12.2Z"}],["path",{"d":"M12 9.4v4.2","strokeWidth":1.5}],["circle",{"cx":"12","cy":"16.4","r":"0.9","fill":"currentColor","stroke":"none"}]];

export const SysWarnIcon = /* @__PURE__ */ createHermesIcon(
  "sys-warn",
  "SysWarnIcon",
  TONE,
  STROKES,
);
