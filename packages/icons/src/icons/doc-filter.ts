import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M4 5.2h16l-6.2 7.2v6.2l-3.6-1.8v-4.4L4 5.2Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M4 5.2h16l-6.2 7.2v6.2l-3.6-1.8v-4.4L4 5.2Z"}]];

export const DocFilterIcon = /* @__PURE__ */ createHermesIcon(
  "doc-filter",
  "DocFilterIcon",
  TONE,
  STROKES,
);
