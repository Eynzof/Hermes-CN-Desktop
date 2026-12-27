import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"8.5"}]];
const STROKES: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"8.5"}],["path",{"d":"m9.2 9.2 5.6 5.6M14.8 9.2l-5.6 5.6","strokeWidth":1.5}]];

export const SysFailIcon = /* @__PURE__ */ createHermesIcon(
  "sys-fail",
  "SysFailIcon",
  TONE,
  STROKES,
);
