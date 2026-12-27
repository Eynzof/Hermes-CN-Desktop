import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"m3.5 19.2 2.2-8.2a1.8 1.8 0 0 1 1.7-1.3h12.2a1.3 1.3 0 0 1 1.3 1.6l-1.8 6.8a1.8 1.8 0 0 1-1.7 1.3H3.5Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M3.5 18.6V7.2a2 2 0 0 1 2-2h3.6l1.7 2h6.8a1.8 1.8 0 0 1 1.8 1.8v.7"}],["path",{"d":"m3.5 18.6 2.1-7.4a1.6 1.6 0 0 1 1.6-1.2h12.4a1.2 1.2 0 0 1 1.2 1.5l-1.8 6.4a1.8 1.8 0 0 1-1.7 1.3H4.8a1.3 1.3 0 0 1-1.3-.6Z"}]];

export const DocFolderOpenIcon = /* @__PURE__ */ createHermesIcon(
  "doc-folder-open",
  "DocFolderOpenIcon",
  TONE,
  STROKES,
);
