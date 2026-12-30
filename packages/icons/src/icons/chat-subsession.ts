import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [
  ["rect", { x: "3.5", y: "3.5", width: "11.5", height: "8", rx: "2" }],
  ["rect", { x: "10.5", y: "13.5", width: "10", height: "7", rx: "2" }],
];

const STROKES: readonly IconNodeElement[] = [
  ["rect", { x: "3.5", y: "3.5", width: "11.5", height: "8", rx: "2" }],
  ["path", { d: "M6.8 11.5v3.3a2.2 2.2 0 0 0 2.2 2.2h1.5" }],
  ["rect", { x: "10.5", y: "13.5", width: "10", height: "7", rx: "2" }],
];

export const ChatSubsessionIcon = /* @__PURE__ */ createHermesIcon(
  "chat-subsession",
  "ChatSubsessionIcon",
  TONE,
  STROKES,
);
