import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M8.5 4h8.3a2 2 0 0 1 2 2v11.8a2 2 0 0 1-2 2H6.5V6a2 2 0 0 1 2-2Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M6.5 16.6V6a2 2 0 0 1 2-2h8.3a2 2 0 0 1 2 2v11.8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-1.2h11.8v1.2a2 2 0 0 0 2 2"}],["path",{"d":"M9.8 8.4h5.6M9.8 11.8h4.2","strokeWidth":1.35}]];

export const SysLogsIcon = /* @__PURE__ */ createHermesIcon(
  "sys-logs",
  "SysLogsIcon",
  TONE,
  STROKES,
);
