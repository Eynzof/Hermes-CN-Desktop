import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"3.8","y":"4.2","width":"16.4","height":"15.6","rx":"2.4"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"m3.5 3.5 17 17"}],["path",{"d":"M8.5 4.2h9.3a2.4 2.4 0 0 1 2.4 2.4v9.3M18.2 19.8H6.2a2.4 2.4 0 0 1-2.4-2.4V6.6"}],["path",{"d":"m4.2 16.8 4.4-4.2a1.4 1.4 0 0 1 2 0l1.2 1.2","strokeWidth":1.35}]];

export const DocImageBrokenIcon = /* @__PURE__ */ createHermesIcon(
  "doc-image-broken",
  "DocImageBrokenIcon",
  TONE,
  STROKES,
);
