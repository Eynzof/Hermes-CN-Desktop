import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"4","y":"7.5","width":"16","height":"12.5","rx":"2.2"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M3.5 7.5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v10a2.5 2.5 0 0 1-2.5 2.5H6a2.5 2.5 0 0 1-2.5-2.5v-10Z"}],["path",{"d":"M3.5 9.2h17","strokeWidth":1.35}],["path",{"d":"M9.5 12.2v4.6m0 0-1.6-1.6m1.6 1.6 1.6-1.6M14.5 16.8v-4.6m0 0-1.6 1.6m1.6-1.6 1.6 1.6","strokeWidth":1.35}]];

export const AiBackupIcon = /* @__PURE__ */ createHermesIcon(
  "ai-backup",
  "AiBackupIcon",
  TONE,
  STROKES,
);
