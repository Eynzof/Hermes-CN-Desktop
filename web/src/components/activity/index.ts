// 执行历史面板与状态行（规格 §2、§3、§7）。纯函数在 @/lib/activity。
export { ActivityPanel, historyAsText, resetActivityPanelMemory } from "./activity-panel";
export type { ActivityPanelProps } from "./activity-panel";
export { ActivityLine, commonPrefixLength, preferTurnPhase } from "./activity-line";
export { ActivityTail } from "./activity-tail";
export type { ActivityTailProps } from "./activity-tail";
export type { ActivityLineProps } from "./activity-line";
export { HistoryItem } from "./history-item";
export type { HistoryItemProps } from "./history-item";
export { ToolStepDetail } from "./tool-step-detail";
export type { ToolStepDetailProps } from "./tool-step-detail";
export { KIND_ICON, STATE_ICON, THOUGHT_ICON, itemIcon } from "./activity-icons";
export { useNow, useSteadyActivity } from "@/lib/activity/use-steady-activity";
export type { SteadyActivity } from "@/lib/activity/use-steady-activity";
