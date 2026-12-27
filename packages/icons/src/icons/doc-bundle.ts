import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"m12 4 8.2 4.3L12 12.6 3.8 8.3 12 4Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"m12 4 8.2 4.3L12 12.6 3.8 8.3 12 4Z"}],["path",{"d":"m3.8 12.2 8.2 4.3 8.2-4.3"}],["path",{"d":"m3.8 16 8.2 4.3 8.2-4.3","strokeWidth":1.35}]];

export const DocBundleIcon = /* @__PURE__ */ createHermesIcon(
  "doc-bundle",
  "DocBundleIcon",
  TONE,
  STROKES,
);
