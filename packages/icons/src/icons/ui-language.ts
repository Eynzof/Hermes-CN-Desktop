import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M4.2 6.8h8.6M8.5 4.2v2.6M11.2 6.8c-.7 3.2-2.6 5.8-6 7.4M6.6 9.6c1.2 1.8 2.9 3.3 4.8 4.2","strokeWidth":1.4}],["path",{"d":"m13 19.6 3.5-8.4 3.5 8.4M14.2 16.8h4.6","strokeWidth":1.4}]];

export const UiLanguageIcon = /* @__PURE__ */ createHermesIcon(
  "ui-language",
  "UiLanguageIcon",
  TONE,
  STROKES,
);
