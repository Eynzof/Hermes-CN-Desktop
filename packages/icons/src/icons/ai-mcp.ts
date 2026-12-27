import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"3.5","y":"11","width":"7.5","height":"7.5","rx":"2"}],["rect",{"x":"13","y":"5.5","width":"7.5","height":"7.5","rx":"2"}]];
const STROKES: readonly IconNodeElement[] = [["rect",{"x":"3.5","y":"11","width":"7.5","height":"7.5","rx":"2"}],["rect",{"x":"13","y":"5.5","width":"7.5","height":"7.5","rx":"2"}],["path",{"d":"M11 14.75h2.5a1.5 1.5 0 0 0 1.5-1.5V13"}],["path",{"d":"M13 9.25h-2.5a1.5 1.5 0 0 0-1.5 1.5V11","strokeWidth":1.35}],["circle",{"cx":"7.25","cy":"14.75","r":"0.9","fill":"currentColor","stroke":"none"}],["circle",{"cx":"16.75","cy":"9.25","r":"0.9","fill":"currentColor","stroke":"none"}]];

export const AiMcpIcon = /* @__PURE__ */ createHermesIcon(
  "ai-mcp",
  "AiMcpIcon",
  TONE,
  STROKES,
);
