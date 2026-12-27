import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"m4 7.5 1.8 1.8 3.2-3.4M4 15.5l1.8 1.8 3.2-3.4","strokeWidth":1.45}],["path",{"d":"M12 7.5h8M12 12h8M12 16.5h8"}]];

export const DocChecklistIcon = /* @__PURE__ */ createHermesIcon(
  "doc-checklist",
  "DocChecklistIcon",
  TONE,
  STROKES,
);
