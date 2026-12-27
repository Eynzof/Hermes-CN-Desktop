import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M3.5 8.5h15v-2a2 2 0 0 0-2-2h-11a2 2 0 0 0-2 2v2Z"}],["circle",{"cx":"16.5","cy":"16.5","r":"4"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M18.5 10.2V6.5a2 2 0 0 0-2-2h-11a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h4.7"}],["path",{"d":"M7.5 2.8v3M14.5 2.8v3M3.5 8.8h15","strokeWidth":1.35}],["circle",{"cx":"16.5","cy":"16.5","r":"4"}],["path",{"d":"M16.5 14.8v1.8l1.2.9","strokeWidth":1.3}]];

export const AiCronIcon = /* @__PURE__ */ createHermesIcon(
  "ai-cron",
  "AiCronIcon",
  TONE,
  STROKES,
);
