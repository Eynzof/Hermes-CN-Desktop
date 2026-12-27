import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M3.5 7.5a2 2 0 0 1 2-2h3.8l1.8 2h7.4a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-10Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M3.5 7.5a2 2 0 0 1 2-2h3.8c.5 0 1 .24 1.3.65l1 1.35h6.9a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-10Z"}]];

export const DocFolderIcon = /* @__PURE__ */ createHermesIcon(
  "doc-folder",
  "DocFolderIcon",
  TONE,
  STROKES,
);
