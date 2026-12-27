import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M19.8 11.2A7.8 7.8 0 0 0 6.5 6.5L4.5 8.5M4.5 4.8v3.7h3.7"}],["path",{"d":"M4.2 12.8a7.8 7.8 0 0 0 13.3 4.7l2-2M19.5 19.2v-3.7h-3.7"}]];

export const ImRefreshIcon = /* @__PURE__ */ createHermesIcon(
  "im-refresh",
  "ImRefreshIcon",
  TONE,
  STROKES,
);
