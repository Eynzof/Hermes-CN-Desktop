import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M6.2 10.4a5.8 5.8 0 0 1 11.6 0c0 3.6 1.2 5 1.8 5.8H4.4c.6-.8 1.8-2.2 1.8-5.8Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M6.2 10.4a5.8 5.8 0 0 1 11.6 0c0 3.6 1.2 5 1.8 5.8H4.4c.6-.8 1.8-2.2 1.8-5.8Z"}],["path",{"d":"M9.8 18.8a2.4 2.4 0 0 0 4.4 0"}]];

export const UiBellIcon = /* @__PURE__ */ createHermesIcon(
  "ui-bell",
  "UiBellIcon",
  TONE,
  STROKES,
);
