import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"3.2","y":"4.5","width":"17.6","height":"11.5","rx":"2.2"}]];
const STROKES: readonly IconNodeElement[] = [["rect",{"x":"3.2","y":"4.5","width":"17.6","height":"11.5","rx":"2.2"}],["path",{"d":"M12 16v3.8M8.2 19.8h7.6"}]];

export const ImDesktopIcon = /* @__PURE__ */ createHermesIcon(
  "im-desktop",
  "ImDesktopIcon",
  TONE,
  STROKES,
);
