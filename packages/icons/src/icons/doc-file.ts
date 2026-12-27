import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M13.8 3.5 18.5 8.2h-3.7a1 1 0 0 1-1-1V3.5Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M6.8 3.5H14l4.5 4.5v10.8a1.8 1.8 0 0 1-1.8 1.8H6.8A1.8 1.8 0 0 1 5 18.8V5.3a1.8 1.8 0 0 1 1.8-1.8Z"}],["path",{"d":"M13.8 3.5v3.7a1 1 0 0 0 1 1h3.7","strokeWidth":1.35}]];

export const DocFileIcon = /* @__PURE__ */ createHermesIcon(
  "doc-file",
  "DocFileIcon",
  TONE,
  STROKES,
);
