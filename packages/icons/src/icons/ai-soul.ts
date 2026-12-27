import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M5.5 11.2a6.5 6.5 0 0 1 13 0v7.6c-1.1-1.3-2.2-1.3-3.25 0-1.1-1.3-2.15-1.3-3.25 0-1.1-1.3-2.15-1.3-3.25 0-1.05-1.3-2.15-1.3-3.25 0v-7.6Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M5.5 11.2a6.5 6.5 0 0 1 13 0v7.6c-1.1-1.3-2.2-1.3-3.25 0-1.1-1.3-2.15-1.3-3.25 0-1.1-1.3-2.15-1.3-3.25 0-1.05-1.3-2.15-1.3-3.25 0v-7.6Z"}],["circle",{"cx":"9.8","cy":"11","r":"0.95","fill":"currentColor","stroke":"none"}],["circle",{"cx":"14.2","cy":"11","r":"0.95","fill":"currentColor","stroke":"none"}]];

export const AiSoulIcon = /* @__PURE__ */ createHermesIcon(
  "ai-soul",
  "AiSoulIcon",
  TONE,
  STROKES,
);
