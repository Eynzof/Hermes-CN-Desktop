import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M12 3.5 19 6.3v5.4c0 4.5-3 7.6-7 8.8-4-1.2-7-4.3-7-8.8V6.3L12 3.5Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M12 3.5 19 6.3v5.4c0 4.5-3 7.6-7 8.8-4-1.2-7-4.3-7-8.8V6.3L12 3.5Z"}],["path",{"d":"m9.2 12 2 2 4-4.2","strokeWidth":1.5}]];

export const SysShieldOkIcon = /* @__PURE__ */ createHermesIcon(
  "sys-shield-ok",
  "SysShieldOkIcon",
  TONE,
  STROKES,
);
