import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"3"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M2.8 12s3.4-6 9.2-6 9.2 6 9.2 6-3.4 6-9.2 6-9.2-6-9.2-6Z"}],["circle",{"cx":"12","cy":"12","r":"2.8"}]];

export const UiEyeIcon = /* @__PURE__ */ createHermesIcon(
  "ui-eye",
  "UiEyeIcon",
  TONE,
  STROKES,
);
