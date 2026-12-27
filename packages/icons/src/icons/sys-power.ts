import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"13","r":"6.8"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M12 3.8v7.6"}],["path",{"d":"M7.2 6.8a7.4 7.4 0 1 0 9.6 0"}]];

export const SysPowerIcon = /* @__PURE__ */ createHermesIcon(
  "sys-power",
  "SysPowerIcon",
  TONE,
  STROKES,
);
