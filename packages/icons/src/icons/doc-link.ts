import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"3","y":"8.2","width":"18","height":"7.6","rx":"3.8"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M9.5 15.8H7a3.8 3.8 0 0 1 0-7.6h2.5M14.5 8.2H17a3.8 3.8 0 0 1 0 7.6h-2.5"}],["path",{"d":"M8.5 12h7","strokeWidth":1.4}]];

export const DocLinkIcon = /* @__PURE__ */ createHermesIcon(
  "doc-link",
  "DocLinkIcon",
  TONE,
  STROKES,
);
