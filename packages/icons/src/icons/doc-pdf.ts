import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"3.5","y":"12.2","width":"13.5","height":"5.4","rx":"1.4"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M5 12.2V5.3a1.8 1.8 0 0 1 1.8-1.8H14l4.5 4.5v10.8a1.8 1.8 0 0 1-1.8 1.8H6.8A1.8 1.8 0 0 1 5 18.8v-1.2"}],["path",{"d":"M13.8 3.5v3.7a1 1 0 0 0 1 1h3.7","strokeWidth":1.35}],["rect",{"x":"3.5","y":"12.2","width":"13.5","height":"5.4","rx":"1.4","strokeWidth":1.4}],["path",{"d":"M6.5 16.2v-2.6h1.3a.85.85 0 0 1 0 1.7H6.5M10.4 14.9h3.8","strokeWidth":1.25}]];

export const DocPdfIcon = /* @__PURE__ */ createHermesIcon(
  "doc-pdf",
  "DocPdfIcon",
  TONE,
  STROKES,
);
