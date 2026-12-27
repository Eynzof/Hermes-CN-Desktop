import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"m3.5 3.5 17 17"}],["path",{"d":"M9.8 6.3A9.6 9.6 0 0 1 12 6c5.8 0 9.2 6 9.2 6a15 15 0 0 1-3.3 4M6.4 8.2A14.5 14.5 0 0 0 2.8 12s3.4 6 9.2 6a9.6 9.6 0 0 0 3.2-.5"}],["path",{"d":"M10.2 10.2a2.6 2.6 0 0 0 3.6 3.6","strokeWidth":1.35}]];

export const UiEyeOffIcon = /* @__PURE__ */ createHermesIcon(
  "ui-eye-off",
  "UiEyeOffIcon",
  TONE,
  STROKES,
);
