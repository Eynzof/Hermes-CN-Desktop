import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"3.5","y":"4.5","width":"17","height":"11.5","rx":"2.2"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M12.5 4.5H5.7a2.2 2.2 0 0 0-2.2 2.2v7.1A2.2 2.2 0 0 0 5.7 16h12.6a2.2 2.2 0 0 0 2.2-2.2V12"}],["path",{"d":"M12 16v3.8M8.5 19.8h7"}],["circle",{"cx":"17.8","cy":"7","r":"2.2","strokeWidth":1.35}],["path",{"d":"M17.8 3.6v1.2M17.8 9.2v1.2M14.4 7h1.2M20 7h1.2","strokeWidth":1.25}]];

export const SysEnvIcon = /* @__PURE__ */ createHermesIcon(
  "sys-env",
  "SysEnvIcon",
  TONE,
  STROKES,
);
