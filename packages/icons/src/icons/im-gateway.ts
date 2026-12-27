import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"3.5","y":"4.5","width":"17","height":"6.2","rx":"1.8"}],["rect",{"x":"3.5","y":"13.3","width":"17","height":"6.2","rx":"1.8"}]];
const STROKES: readonly IconNodeElement[] = [["rect",{"x":"3.5","y":"4.5","width":"17","height":"6.2","rx":"1.8"}],["rect",{"x":"3.5","y":"13.3","width":"17","height":"6.2","rx":"1.8"}],["circle",{"cx":"7","cy":"7.6","r":"0.9","fill":"currentColor","stroke":"none"}],["circle",{"cx":"7","cy":"16.4","r":"0.9","fill":"currentColor","stroke":"none"}],["path",{"d":"M11 7.6h6M11 16.4h6","strokeWidth":1.35}]];

export const ImGatewayIcon = /* @__PURE__ */ createHermesIcon(
  "im-gateway",
  "ImGatewayIcon",
  TONE,
  STROKES,
);
