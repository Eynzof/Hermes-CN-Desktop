import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M5.5 5.2a1.4 1.4 0 0 1 1.4-1.4h6.2a1.4 1.4 0 0 1 1.4 1.4V20h-9V5.2Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M5.5 20V5.2a1.4 1.4 0 0 1 1.4-1.4h6.2a1.4 1.4 0 0 1 1.4 1.4V20"}],["path",{"d":"M14.5 10.2h3a1.4 1.4 0 0 1 1.4 1.4V20M3.5 20h17"}],["path",{"d":"M8.5 8h3M8.5 11.4h3M8.5 14.8h3","strokeWidth":1.35}]];

export const UiOrgIcon = /* @__PURE__ */ createHermesIcon(
  "ui-org",
  "UiOrgIcon",
  TONE,
  STROKES,
);
