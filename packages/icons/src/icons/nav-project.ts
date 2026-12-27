import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M3.5 9.5h17v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-8Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M3.5 7.5a2 2 0 0 1 2-2h3.9c.5 0 1 .25 1.3.67l1 1.33h6.8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-10Z"}],["path",{"d":"M3.5 10h17","strokeWidth":1.35,"opacity":0.45}]];

export const NavProjectIcon = /* @__PURE__ */ createHermesIcon(
  "nav-project",
  "NavProjectIcon",
  TONE,
  STROKES,
);
