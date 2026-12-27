import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"6.5","y":"6.5","width":"11","height":"11","rx":"1.6"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M4 8.5V6a2 2 0 0 1 2-2h2.5M15.5 4H18a2 2 0 0 1 2 2v2.5M20 15.5V18a2 2 0 0 1-2 2h-2.5M8.5 20H6a2 2 0 0 1-2-2v-2.5"}],["path",{"d":"M4.5 12h15","strokeWidth":1.4}]];

export const ImQrScanIcon = /* @__PURE__ */ createHermesIcon(
  "im-qr-scan",
  "ImQrScanIcon",
  TONE,
  STROKES,
);
