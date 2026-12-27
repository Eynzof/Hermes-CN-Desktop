import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"7.5","y":"8","width":"9","height":"11","rx":"4.5"}]];
const STROKES: readonly IconNodeElement[] = [["rect",{"x":"7.5","y":"8","width":"9","height":"11","rx":"4.5"}],["path",{"d":"M9.2 8.2a2.8 2.8 0 0 1 5.6 0M12 10.5V19","strokeWidth":1.35}],["path",{"d":"m8.2 4.2 1.5 1.8M15.8 4.2 14.3 6M4.2 10.2h3.3M16.5 10.2h3.3M3.8 13.8h3.7M16.5 13.8h3.7M4.8 17.4l2.9-1.2M19.2 17.4l-2.9-1.2","strokeWidth":1.3}]];

export const SysDebugIcon = /* @__PURE__ */ createHermesIcon(
  "sys-debug",
  "SysDebugIcon",
  TONE,
  STROKES,
);
