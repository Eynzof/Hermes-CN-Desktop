import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M12 5.4a3 3 0 0 0-5.8 1 2.9 2.9 0 0 0-2 4.6 3.1 3.1 0 0 0 1.4 5.6 2.9 2.9 0 0 0 6.4 1.6 2.9 2.9 0 0 0 6.4-1.6 3.1 3.1 0 0 0 1.4-5.6 2.9 2.9 0 0 0-2-4.6 3 3 0 0 0-5.8-1Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M12 5.2v13.6"}],["path",{"d":"M12 5.6a3 3 0 0 0-5.7 1.1 2.9 2.9 0 0 0-2 4.4 3.1 3.1 0 0 0 1.4 5.5A3 3 0 0 0 12 18.3"}],["path",{"d":"M12 5.6a3 3 0 0 1 5.7 1.1 2.9 2.9 0 0 1 2 4.4 3.1 3.1 0 0 1-1.4 5.5A3 3 0 0 1 12 18.3"}],["path",{"d":"M8.4 9.6c0 1.1.8 1.8 1.8 1.8M15.6 9.6c0 1.1-.8 1.8-1.8 1.8M8.8 14.5c.7-.5 1.5-.5 2.2 0M15.2 14.5c-.7-.5-1.5-.5-2.2 0","strokeWidth":1.2,"opacity":0.6}]];

export const AiMemoryIcon = /* @__PURE__ */ createHermesIcon(
  "ai-memory",
  "AiMemoryIcon",
  TONE,
  STROKES,
);
