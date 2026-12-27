import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M4.5 7.5a2 2 0 0 1 2-2h3.4l1.7 2h6.9a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-12a2 2 0 0 1-2-2v-10Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M4.5 9.2V7.5a2 2 0 0 1 2-2h3.4l1.7 2h6.9a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-12a2 2 0 0 1-2-2v-1.2"}],["path",{"d":"M3 13.5h8.5m0 0-2.4-2.4m2.4 2.4-2.4 2.4","strokeWidth":1.4}]];

export const DocFolderMoveIcon = /* @__PURE__ */ createHermesIcon(
  "doc-folder-move",
  "DocFolderMoveIcon",
  TONE,
  STROKES,
);
