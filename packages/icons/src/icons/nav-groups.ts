import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["circle",{"cx":"9.2","cy":"8.5","r":"3"}],["path",{"d":"M3.5 19a5.7 5.7 0 0 1 11.4 0Z"}]];
const STROKES: readonly IconNodeElement[] = [["circle",{"cx":"9.2","cy":"8.5","r":"3"}],["path",{"d":"M3.5 19.2a5.7 5.7 0 0 1 11.4 0"}],["path",{"d":"M15.3 6.2a2.6 2.6 0 0 1 0 5","strokeWidth":1.35}],["path",{"d":"M16.5 14.3a4.6 4.6 0 0 1 4 4.9","strokeWidth":1.35}]];

export const NavGroupsIcon = /* @__PURE__ */ createHermesIcon(
  "nav-groups",
  "NavGroupsIcon",
  TONE,
  STROKES,
);
