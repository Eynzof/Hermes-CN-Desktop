import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M10.5 4.2 12.1 9.4 17.3 11 12.1 12.6 10.5 17.8 8.9 12.6 3.7 11 8.9 9.4 10.5 4.2Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M10.5 4.2 12.1 9.4 17.3 11 12.1 12.6 10.5 17.8 8.9 12.6 3.7 11 8.9 9.4 10.5 4.2Z"}],["path",{"d":"M18 4.2v3.6M16.2 6h3.6","strokeWidth":1.35}],["path",{"d":"M17.5 15.8v2.4M16.3 17h2.4","strokeWidth":1.25}]];

export const AiSkillsIcon = /* @__PURE__ */ createHermesIcon(
  "ai-skills",
  "AiSkillsIcon",
  TONE,
  STROKES,
);
