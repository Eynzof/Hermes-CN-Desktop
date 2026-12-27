import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["circle",{"cx":"9.2","cy":"8.2","r":"3.2"}],["path",{"d":"M3.5 19.2a5.7 5.7 0 0 1 11.4 0Z"}]];
const STROKES: readonly IconNodeElement[] = [["circle",{"cx":"9.2","cy":"8.2","r":"3.2"}],["path",{"d":"M3.5 19.2a5.7 5.7 0 0 1 10.6-3"}],["path",{"d":"m15 15.5 2 2 3.8-4.2","strokeWidth":1.5}]];

export const ImPairingIcon = /* @__PURE__ */ createHermesIcon(
  "im-pairing",
  "ImPairingIcon",
  TONE,
  STROKES,
);
