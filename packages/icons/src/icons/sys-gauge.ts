import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M4.2 16.5a8.5 8.5 0 1 1 15.6 0H4.2Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M4.5 17.2a8.5 8.5 0 1 1 15 0"}],["path",{"d":"m12 15.5 3.8-4.5","strokeWidth":1.5}],["circle",{"cx":"12","cy":"15.5","r":"1.4","strokeWidth":1.4}]];

export const SysGaugeIcon = /* @__PURE__ */ createHermesIcon(
  "sys-gauge",
  "SysGaugeIcon",
  TONE,
  STROKES,
);
