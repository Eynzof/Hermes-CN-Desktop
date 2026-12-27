import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M6.8 3.5H14l4.5 4.5v10.8a1.8 1.8 0 0 1-1.8 1.8H6.8A1.8 1.8 0 0 1 5 18.8V5.3a1.8 1.8 0 0 1 1.8-1.8Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M6.8 3.5H14l4.5 4.5v10.8a1.8 1.8 0 0 1-1.8 1.8H6.8A1.8 1.8 0 0 1 5 18.8V5.3a1.8 1.8 0 0 1 1.8-1.8Z"}],["path",{"d":"M13.8 3.5v3.7a1 1 0 0 0 1 1h3.7","strokeWidth":1.35}],["path",{"d":"M8.5 11.2h7M8.5 14.4h7M8.5 17.4h4.4","strokeWidth":1.3}]];

export const DocMarkdownIcon = /* @__PURE__ */ createHermesIcon(
  "doc-markdown",
  "DocMarkdownIcon",
  TONE,
  STROKES,
);
