import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M4.5 6.2h15M11 12h8.5M11 17.8h8.5"}],["path",{"d":"M6.2 6.2v9.6a2 2 0 0 0 2 2H9M6.2 12H9","strokeWidth":1.35}]];

export const DocTreeIcon = /* @__PURE__ */ createHermesIcon(
  "doc-tree",
  "DocTreeIcon",
  TONE,
  STROKES,
);
