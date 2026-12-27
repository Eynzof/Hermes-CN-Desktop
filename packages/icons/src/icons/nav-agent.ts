import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"4","y":"7.5","width":"16","height":"11.5","rx":"3"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M12 4v3.5"}],["circle",{"cx":"12","cy":"3.5","r":"0.9","fill":"currentColor","stroke":"none"}],["rect",{"x":"4","y":"7.5","width":"16","height":"11.5","rx":"3"}],["path",{"d":"M2.5 12v2.5M21.5 12v2.5","strokeWidth":1.35}],["circle",{"cx":"9.2","cy":"13.2","r":"1","fill":"currentColor","stroke":"none"}],["circle",{"cx":"14.8","cy":"13.2","r":"1","fill":"currentColor","stroke":"none"}],["path",{"d":"M9.8 16.3h4.4","strokeWidth":1.35,"opacity":0.6}]];

export const NavAgentIcon = /* @__PURE__ */ createHermesIcon(
  "nav-agent",
  "NavAgentIcon",
  TONE,
  STROKES,
);
