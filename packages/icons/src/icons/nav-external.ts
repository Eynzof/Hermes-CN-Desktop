import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"4","y":"6.5","width":"13.5","height":"13.5","rx":"2.2"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M14.5 4h5.5v5.5"}],["path",{"d":"M11 13 20 4"}],["path",{"d":"M17.5 13.2v4.3a2.2 2.2 0 0 1-2.2 2.2H6.2A2.2 2.2 0 0 1 4 17.5V8.4a2.2 2.2 0 0 1 2.2-2.2h4.3"}]];

export const NavExternalIcon = /* @__PURE__ */ createHermesIcon(
  "nav-external",
  "NavExternalIcon",
  TONE,
  STROKES,
);
