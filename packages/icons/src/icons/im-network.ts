import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"6.2","r":"2.2"}],["circle",{"cx":"6.2","cy":"17.5","r":"2.2"}],["circle",{"cx":"17.8","cy":"17.5","r":"2.2"}]];
const STROKES: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"6.2","r":"2.2"}],["circle",{"cx":"6.2","cy":"17.5","r":"2.2"}],["circle",{"cx":"17.8","cy":"17.5","r":"2.2"}],["path",{"d":"M12 8.4V12m0 0-4.6 3.6M12 12l4.6 3.6","strokeWidth":1.4}],["circle",{"cx":"12","cy":"12","r":"1.2","fill":"currentColor","stroke":"none"}]];

export const ImNetworkIcon = /* @__PURE__ */ createHermesIcon(
  "im-network",
  "ImNetworkIcon",
  TONE,
  STROKES,
);
