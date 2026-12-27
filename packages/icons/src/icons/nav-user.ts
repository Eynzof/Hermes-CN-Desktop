import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"8.2","r":"3.4"}],["path",{"d":"M5 19.5a7 7 0 0 1 14 0Z"}]];
const STROKES: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"8.2","r":"3.4"}],["path",{"d":"M5 19.5a7 7 0 0 1 14 0"}]];

export const NavUserIcon = /* @__PURE__ */ createHermesIcon(
  "nav-user",
  "NavUserIcon",
  TONE,
  STROKES,
);
