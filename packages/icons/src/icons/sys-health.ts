import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M12 19.6S4.2 14.8 4.2 9.4a4.4 4.4 0 0 1 7.8-2.8 4.4 4.4 0 0 1 7.8 2.8c0 5.4-7.8 10.2-7.8 10.2Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M12 19.6S4.2 14.8 4.2 9.4a4.4 4.4 0 0 1 7.8-2.8 4.4 4.4 0 0 1 7.8 2.8c0 5.4-7.8 10.2-7.8 10.2Z"}],["path",{"d":"M7.2 11.5h2.2l1.2-2.4 2.2 4.6 1.2-2.2h2.8","strokeWidth":1.35}]];

export const SysHealthIcon = /* @__PURE__ */ createHermesIcon(
  "sys-health",
  "SysHealthIcon",
  TONE,
  STROKES,
);
