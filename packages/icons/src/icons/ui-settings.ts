import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"6.4"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M10.6 3.7h2.8l.6 2.1c.6.2 1.2.5 1.7.9l2.1-.6 1.4 2.4-1.5 1.5c.1.6.1 1.3 0 2l1.5 1.5-1.4 2.4-2.1-.6c-.5.4-1.1.7-1.7.9l-.6 2.1h-2.8L10 18.2c-.6-.2-1.2-.5-1.7-.9l-2.1.6-1.4-2.4 1.5-1.5c-.1-.7-.1-1.4 0-2L4.8 8.5l1.4-2.4 2.1.6c.5-.4 1.1-.7 1.7-.9l.6-2.1Z"}],["circle",{"cx":"12","cy":"12","r":"2.8"}]];

export const UiSettingsIcon = /* @__PURE__ */ createHermesIcon(
  "ui-settings",
  "UiSettingsIcon",
  TONE,
  STROKES,
);
