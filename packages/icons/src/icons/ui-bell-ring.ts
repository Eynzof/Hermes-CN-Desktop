import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M6.8 10.6a5.2 5.2 0 0 1 10.4 0c0 3.3 1.1 4.6 1.6 5.4H5.2c.5-.8 1.6-2.1 1.6-5.4Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M6.8 10.6a5.2 5.2 0 0 1 10.4 0c0 3.3 1.1 4.6 1.6 5.4H5.2c.5-.8 1.6-2.1 1.6-5.4Z"}],["path",{"d":"M10 18.8a2.2 2.2 0 0 0 4 0"}],["path",{"d":"M4.2 6.8A8.6 8.6 0 0 1 6.8 4.2M19.8 6.8a8.6 8.6 0 0 0-2.6-2.6","strokeWidth":1.35}]];

export const UiBellRingIcon = /* @__PURE__ */ createHermesIcon(
  "ui-bell-ring",
  "UiBellRingIcon",
  TONE,
  STROKES,
);
