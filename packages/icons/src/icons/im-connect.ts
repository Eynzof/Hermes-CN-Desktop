import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"4","y":"13.5","width":"4.4","height":"4.5","rx":"1.2"}],["rect",{"x":"15.6","y":"6","width":"4.4","height":"4.5","rx":"1.2"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M6.2 18v2.2M17.8 3.8V6"}],["rect",{"x":"4","y":"13.5","width":"4.4","height":"4.5","rx":"1.2"}],["rect",{"x":"15.6","y":"6","width":"4.4","height":"4.5","rx":"1.2"}],["path",{"d":"M6.2 13.5V9.2a2.8 2.8 0 0 1 5.6 0v5.6a2.8 2.8 0 0 0 5.6 0v-4.3","strokeWidth":1.4}]];

export const ImConnectIcon = /* @__PURE__ */ createHermesIcon(
  "im-connect",
  "ImConnectIcon",
  TONE,
  STROKES,
);
