import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M12 3.5 19 6.3v5.4c0 4.5-3 7.6-7 8.8-4-1.2-7-4.3-7-8.8V6.3L12 3.5Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M12 3.5 19 6.3v5.4c0 4.5-3 7.6-7 8.8-4-1.2-7-4.3-7-8.8V6.3L12 3.5Z"}],["path",{"d":"M12 8.4v4.2","strokeWidth":1.5}],["circle",{"cx":"12","cy":"15.5","r":"0.9","fill":"currentColor","stroke":"none"}]];

export const SysShieldAlertIcon = /* @__PURE__ */ createHermesIcon(
  "sys-shield-alert",
  "SysShieldAlertIcon",
  TONE,
  STROKES,
);
