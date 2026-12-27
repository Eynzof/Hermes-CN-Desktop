import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M3.5 7.5a2 2 0 0 1 2-2h3.8l1.8 2h7.4a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-10Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M3.5 7.5a2 2 0 0 1 2-2h3.8l1.8 2h7.4a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-10Z"}],["path",{"d":"M12 11.2v5M9.5 13.7h5","strokeWidth":1.4}]];

export const DocFolderAddIcon = /* @__PURE__ */ createHermesIcon(
  "doc-folder-add",
  "DocFolderAddIcon",
  TONE,
  STROKES,
);
