import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["circle",{"cx":"8.2","cy":"15.6","r":"4.2"}]];
const STROKES: readonly IconNodeElement[] = [["circle",{"cx":"8.2","cy":"15.6","r":"4.2"}],["path",{"d":"m11.2 12.6 8.2-8.2M16.2 7.6l2.4 2.4M18.6 5.2l1.8 1.8"}],["circle",{"cx":"8.2","cy":"15.6","r":"1","fill":"currentColor","stroke":"none"}]];

export const SysKeyIcon = /* @__PURE__ */ createHermesIcon(
  "sys-key",
  "SysKeyIcon",
  TONE,
  STROKES,
);
