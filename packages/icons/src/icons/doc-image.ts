import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"m4.2 17.5 4.4-4.5a1.5 1.5 0 0 1 2.1 0l2.2 2.2 1.8-1.8a1.5 1.5 0 0 1 2.1 0l3 3V18a2 2 0 0 1-2 2H6.2a2 2 0 0 1-2-2v-.5Z"}]];
const STROKES: readonly IconNodeElement[] = [["rect",{"x":"3.8","y":"4.2","width":"16.4","height":"15.6","rx":"2.4"}],["path",{"d":"m4.2 17.2 4.4-4.2a1.4 1.4 0 0 1 2 0l2.3 2.3 1.8-1.8a1.4 1.4 0 0 1 2 0l3.2 3.2","strokeWidth":1.35}],["circle",{"cx":"8.6","cy":"9","r":"1.2","fill":"currentColor","stroke":"none"}]];

export const DocImageIcon = /* @__PURE__ */ createHermesIcon(
  "doc-image",
  "DocImageIcon",
  TONE,
  STROKES,
);
