import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"5","y":"10.8","width":"14","height":"9.4","rx":"2.4"}]];
const STROKES: readonly IconNodeElement[] = [["rect",{"x":"5","y":"10.8","width":"14","height":"9.4","rx":"2.4"}],["path",{"d":"M8.2 10.8V7.6a3.8 3.8 0 0 1 7.2-1.6"}],["circle",{"cx":"12","cy":"15.4","r":"1.1","fill":"currentColor","stroke":"none"}]];

export const SysUnlockIcon = /* @__PURE__ */ createHermesIcon(
  "sys-unlock",
  "SysUnlockIcon",
  TONE,
  STROKES,
);
