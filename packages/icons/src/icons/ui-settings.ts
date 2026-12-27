import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"6.4"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M10.4 5.8L10.55 3.32A8.8 8.8 0 0 1 13.45 3.32L13.6 5.8A6.4 6.4 0 0 1 16.56 7.51L18.79 6.4A8.8 8.8 0 0 1 20.24 8.92L18.17 10.29A6.4 6.4 0 0 1 18.17 13.71L20.24 15.08A8.8 8.8 0 0 1 18.79 17.6L16.56 16.49A6.4 6.4 0 0 1 13.6 18.2L13.45 20.68A8.8 8.8 0 0 1 10.55 20.68L10.4 18.2A6.4 6.4 0 0 1 7.44 16.49L5.21 17.6A8.8 8.8 0 0 1 3.76 15.08L5.83 13.71A6.4 6.4 0 0 1 5.83 10.29L3.76 8.92A8.8 8.8 0 0 1 5.21 6.4L7.44 7.51A6.4 6.4 0 0 1 10.4 5.8Z"}],["circle",{"cx":"12","cy":"12","r":"3"}]];

export const UiSettingsIcon = /* @__PURE__ */ createHermesIcon(
  "ui-settings",
  "UiSettingsIcon",
  TONE,
  STROKES,
);
