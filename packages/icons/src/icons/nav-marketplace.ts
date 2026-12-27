import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M4.5 9.5h15v9.5a1.5 1.5 0 0 1-1.5 1.5H6a1.5 1.5 0 0 1-1.5-1.5V9.5Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M3.5 9.2 5 4.5h14l1.5 4.7a2.4 2.4 0 0 1-4.3 1.3 2.4 2.4 0 0 1-4.2 0 2.4 2.4 0 0 1-4.2 0 2.4 2.4 0 0 1-4.3-1.3Z"}],["path",{"d":"M5 11.2v7.8a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5v-7.8"}],["path",{"d":"M9.8 20.5v-4.8a1.2 1.2 0 0 1 1.2-1.2h2a1.2 1.2 0 0 1 1.2 1.2v4.8","strokeWidth":1.35}]];

export const NavMarketplaceIcon = /* @__PURE__ */ createHermesIcon(
  "nav-marketplace",
  "NavMarketplaceIcon",
  TONE,
  STROKES,
);
