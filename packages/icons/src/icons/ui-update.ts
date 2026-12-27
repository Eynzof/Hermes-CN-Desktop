import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"8.5"}]];
const STROKES: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"8.5"}],["path",{"d":"M12 15.8V8.2m0 0-3 3M12 8.2l3 3","strokeWidth":1.5}]];

export const UiUpdateIcon = /* @__PURE__ */ createHermesIcon(
  "ui-update",
  "UiUpdateIcon",
  TONE,
  STROKES,
);
