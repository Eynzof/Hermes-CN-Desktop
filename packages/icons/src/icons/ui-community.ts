import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M12 19.6S4.2 14.8 4.2 9.4a4.4 4.4 0 0 1 7.8-2.8 4.4 4.4 0 0 1 7.8 2.8c0 5.4-7.8 10.2-7.8 10.2Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M12 19.6S4.2 14.8 4.2 9.4a4.4 4.4 0 0 1 7.8-2.8 4.4 4.4 0 0 1 7.8 2.8c0 5.4-7.8 10.2-7.8 10.2Z"}],["path",{"d":"M9.4 12.2 11.4 14a1.2 1.2 0 0 0 1.6 0l2.2-2.2","strokeWidth":1.35}]];

export const UiCommunityIcon = /* @__PURE__ */ createHermesIcon(
  "ui-community",
  "UiCommunityIcon",
  TONE,
  STROKES,
);
