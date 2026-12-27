import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"8.5"}]];
const STROKES: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"8.5"}],["path",{"d":"M12 7.5V12l3.2 1.9","strokeWidth":1.45}]];

export const SysClockIcon = /* @__PURE__ */ createHermesIcon(
  "sys-clock",
  "SysClockIcon",
  TONE,
  STROKES,
);
