import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"8.5"}]];
const STROKES: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"8.5"}],["path",{"d":"m8.6 12.2 2.3 2.3 4.6-4.8","strokeWidth":1.5}]];

export const SysSuccessIcon = /* @__PURE__ */ createHermesIcon(
  "sys-success",
  "SysSuccessIcon",
  TONE,
  STROKES,
);
