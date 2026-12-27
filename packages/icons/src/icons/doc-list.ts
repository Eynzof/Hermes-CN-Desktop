import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M9 6.5h11M9 12h11M9 17.5h11"}],["circle",{"cx":"5","cy":"6.5","r":"1","fill":"currentColor","stroke":"none"}],["circle",{"cx":"5","cy":"12","r":"1","fill":"currentColor","stroke":"none"}],["circle",{"cx":"5","cy":"17.5","r":"1","fill":"currentColor","stroke":"none"}]];

export const DocListIcon = /* @__PURE__ */ createHermesIcon(
  "doc-list",
  "DocListIcon",
  TONE,
  STROKES,
);
