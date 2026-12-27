import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["circle",{"cx":"7","cy":"6","r":"2.2"}],["circle",{"cx":"7","cy":"18","r":"2.2"}],["circle",{"cx":"17","cy":"8.5","r":"2.2"}]];
const STROKES: readonly IconNodeElement[] = [["circle",{"cx":"7","cy":"6","r":"2.2"}],["circle",{"cx":"7","cy":"18","r":"2.2"}],["circle",{"cx":"17","cy":"8.5","r":"2.2"}],["path",{"d":"M7 8.2v7.6M17 10.7v.6a4.7 4.7 0 0 1-4.7 4.7H9.2"}]];

export const AiGitBranchIcon = /* @__PURE__ */ createHermesIcon(
  "ai-git-branch",
  "AiGitBranchIcon",
  TONE,
  STROKES,
);
