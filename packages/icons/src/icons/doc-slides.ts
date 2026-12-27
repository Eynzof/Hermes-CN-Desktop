import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"3.5","y":"4.5","width":"17","height":"11.2","rx":"2"}]];
const STROKES: readonly IconNodeElement[] = [["rect",{"x":"3.5","y":"4.5","width":"17","height":"11.2","rx":"2"}],["path",{"d":"M12 15.7v4.3M8.5 20h7"}],["path",{"d":"M7.5 12.2v-2.2M11 12.2V8.2M14.5 12.2V9.6","strokeWidth":1.35}]];

export const DocSlidesIcon = /* @__PURE__ */ createHermesIcon(
  "doc-slides",
  "DocSlidesIcon",
  TONE,
  STROKES,
);
