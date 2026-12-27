import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"5","y":"12.5","width":"3.2","height":"7","rx":"1"}],["rect",{"x":"10.4","y":"8.2","width":"3.2","height":"11.3","rx":"1"}],["rect",{"x":"15.8","y":"4.8","width":"3.2","height":"14.7","rx":"1"}]];
const STROKES: readonly IconNodeElement[] = [["rect",{"x":"5","y":"12.5","width":"3.2","height":"7","rx":"1"}],["rect",{"x":"10.4","y":"8.2","width":"3.2","height":"11.3","rx":"1"}],["rect",{"x":"15.8","y":"4.8","width":"3.2","height":"14.7","rx":"1"}],["path",{"d":"M3.2 19.5h17.6","strokeWidth":1.35}]];

export const SysAnalyticsIcon = /* @__PURE__ */ createHermesIcon(
  "sys-analytics",
  "SysAnalyticsIcon",
  TONE,
  STROKES,
);
