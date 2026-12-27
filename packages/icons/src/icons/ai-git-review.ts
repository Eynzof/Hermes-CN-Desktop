import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["circle",{"cx":"6.8","cy":"6.2","r":"2.2"}],["circle",{"cx":"6.8","cy":"17.8","r":"2.2"}],["circle",{"cx":"17.2","cy":"17.8","r":"2.2"}]];
const STROKES: readonly IconNodeElement[] = [["circle",{"cx":"6.8","cy":"6.2","r":"2.2"}],["circle",{"cx":"6.8","cy":"17.8","r":"2.2"}],["circle",{"cx":"17.2","cy":"17.8","r":"2.2"}],["path",{"d":"M6.8 8.4v7.2M13 6.2h2a2.2 2.2 0 0 1 2.2 2.2v7.2"}],["path",{"d":"m14.8 4.4-2 1.8 2 1.8","strokeWidth":1.35}]];

export const AiGitReviewIcon = /* @__PURE__ */ createHermesIcon(
  "ai-git-review",
  "AiGitReviewIcon",
  TONE,
  STROKES,
);
