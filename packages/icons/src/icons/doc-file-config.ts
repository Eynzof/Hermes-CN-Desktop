import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M6.8 3.5H14l4.5 4.5v10.8a1.8 1.8 0 0 1-1.8 1.8H6.8A1.8 1.8 0 0 1 5 18.8V5.3a1.8 1.8 0 0 1 1.8-1.8Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M6.8 3.5H14l4.5 4.5v10.8a1.8 1.8 0 0 1-1.8 1.8H6.8A1.8 1.8 0 0 1 5 18.8V5.3a1.8 1.8 0 0 1 1.8-1.8Z"}],["path",{"d":"M13.8 3.5v3.7a1 1 0 0 0 1 1h3.7","strokeWidth":1.35}],["circle",{"cx":"11.8","cy":"14.2","r":"2.1","strokeWidth":1.35}],["path",{"d":"M11.8 11v1.1M11.8 16.3v1.1M8.6 14.2h1.1M13.9 14.2H15","strokeWidth":1.3}]];

export const DocFileConfigIcon = /* @__PURE__ */ createHermesIcon(
  "doc-file-config",
  "DocFileConfigIcon",
  TONE,
  STROKES,
);
