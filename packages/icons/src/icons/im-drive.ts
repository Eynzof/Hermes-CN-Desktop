import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"3.5","y":"13","width":"17","height":"6.8","rx":"2"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M4.2 13.8 6.4 6a2 2 0 0 1 1.9-1.5h7.4a2 2 0 0 1 1.9 1.5l2.2 7.8"}],["rect",{"x":"3.5","y":"13","width":"17","height":"6.8","rx":"2"}],["circle",{"cx":"16.8","cy":"16.4","r":"0.95","fill":"currentColor","stroke":"none"}],["path",{"d":"M7 16.4h4.2","strokeWidth":1.35}]];

export const ImDriveIcon = /* @__PURE__ */ createHermesIcon(
  "im-drive",
  "ImDriveIcon",
  TONE,
  STROKES,
);
