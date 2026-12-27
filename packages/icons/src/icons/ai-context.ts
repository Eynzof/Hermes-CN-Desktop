import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"5"}]];
const STROKES: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"8.2","opacity":0.28,"strokeWidth":1.5}],["path",{"d":"M12 3.8a8.2 8.2 0 1 1-7.4 11.7"}],["path",{"d":"M9.2 12h5.6M10.2 9.5h3.6M10.2 14.5h3.6","strokeWidth":1.3}]];

export const AiContextIcon = /* @__PURE__ */ createHermesIcon(
  "ai-context",
  "AiContextIcon",
  TONE,
  STROKES,
);
