import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"8.5"}]];
const STROKES: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"8.5"}],["path",{"d":"m6.2 6.2 11.6 11.6","strokeWidth":1.5}]];

export const SysOfflineIcon = /* @__PURE__ */ createHermesIcon(
  "sys-offline",
  "SysOfflineIcon",
  TONE,
  STROKES,
);
