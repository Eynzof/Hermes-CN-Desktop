import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M4.5 15.2h15v2.6a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2v-2.6Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M12 4v11m0 0-3.8-3.8M12 15l3.8-3.8"}],["path",{"d":"M4.5 15.2v2.4a2.2 2.2 0 0 0 2.2 2.2h10.6a2.2 2.2 0 0 0 2.2-2.2v-2.4"}]];

export const DocDownloadIcon = /* @__PURE__ */ createHermesIcon(
  "doc-download",
  "DocDownloadIcon",
  TONE,
  STROKES,
);
