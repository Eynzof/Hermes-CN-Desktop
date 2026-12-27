import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["circle",{"cx":"9.2","cy":"7","r":"2"}],["circle",{"cx":"15.2","cy":"12","r":"2"}],["circle",{"cx":"10.2","cy":"17","r":"2"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M3.8 7h3.4M11.2 7h9M3.8 12h9.4M17.2 12h3M3.8 17h4.4M12.2 17h8","strokeWidth":1.4}],["circle",{"cx":"9.2","cy":"7","r":"2"}],["circle",{"cx":"15.2","cy":"12","r":"2"}],["circle",{"cx":"10.2","cy":"17","r":"2"}]];

export const UiSlidersIcon = /* @__PURE__ */ createHermesIcon(
  "ui-sliders",
  "UiSlidersIcon",
  TONE,
  STROKES,
);
