// 「执行历史」面板与状态行的纯函数部分。组件在 components/activity/。

export type {
  ActivityAgent,
  ActivityEvent,
  ActivityUsage,
  AssistantTextEvent,
  GroupRow,
  GroupStatus,
  HistoryFilter,
  HistoryGroup,
  HistoryItem,
  ReasoningEvent,
  StateEvent,
  StepRow,
  ThoughtRow,
  ToolEvent,
  ToolKind,
  UserEvent,
} from "./types";
export { isImportantTool, kindOf, mcpServerOf, resolveTool, toolBaseName } from "./tool-kind";
export { describeTool, filePathOf, humanToolName, KIND_LABEL, stepText, thoughtLine, toolBrief } from "./describe";
export type { ToolBrief } from "./describe";
export { countKinds, listNames, phraseKinds, splitTurns, summarizeGroup, summarizeTurn } from "./summary";
export type { KindCount, TurnSummary } from "./summary";
export { DEFAULT_DIVIDER_GAP_MS, filterHistory, groupHistory } from "./group-history";
export type { GroupHistoryOptions } from "./group-history";
export {
  diffStrings,
  languageOf,
  parseDiff,
  previewLines,
  readNumberedLines,
  toolCallParts,
  toolResultParts,
} from "./tool-parts";
export type { ChecklistStatus, DiffMark, DiffRow, ToolPart } from "./tool-parts";
export { activitySteps, steady, STEADY_MIN_MS, toolActivityText, turnStartedAt } from "./steady";
export type { SteadyOptions, SteadyResult, SteadyStage, SteadyState, SteadyStep } from "./steady";
export { tailView, withoutDelay } from "./tail";
export type { TailPhase, TailView } from "./tail";
export { formatClock, formatSpan, formatStepDuration, formatTokens } from "./format";
export { explainError } from "./errors";
export type { ErrorExplanation } from "./errors";
export { jsonPreview } from "./json-shorten";
export type { ShortenOptions } from "./json-shorten";
