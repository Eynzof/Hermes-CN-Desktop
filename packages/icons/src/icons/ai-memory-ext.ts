import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M12 5.4a3 3 0 0 0-5.7 1.1 2.9 2.9 0 0 0-2 4.4 3.1 3.1 0 0 0 1.4 5.5A3 3 0 0 0 12 18.3V5.4Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M12 5v14"}],["path",{"d":"M12 5.6a3 3 0 0 0-5.7 1.1 2.9 2.9 0 0 0-2 4.4 3.1 3.1 0 0 0 1.4 5.5A3 3 0 0 0 12 18.3"}],["path",{"d":"M12 8.5h3.5l1.5-1.5M12 12h6.2M12 15.5h3.5l1.5 1.5","strokeWidth":1.35}],["circle",{"cx":"18.2","cy":"5.8","r":"1.2","strokeWidth":1.35}],["circle",{"cx":"19.5","cy":"12","r":"1.2","strokeWidth":1.35}],["circle",{"cx":"18.2","cy":"18.2","r":"1.2","strokeWidth":1.35}]];

export const AiMemoryExtIcon = /* @__PURE__ */ createHermesIcon(
  "ai-memory-ext",
  "AiMemoryExtIcon",
  TONE,
  STROKES,
);
