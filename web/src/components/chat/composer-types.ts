import type {
  CommandsCatalogResult,
  ModelOptionsResult,
  PendingRouteView,
  SessionSummary,
  SessionUsageResult,
  SkillInfo,
  SlashCompletionResult,
} from "@hermes/protocol";
import type { ContextInspector } from "@/hooks/use-context-inventory";
import type { ReasoningEffort, ReasoningEffortDisplay } from "@/lib/reasoning-effort";
import type { MentionAgent } from "@/lib/composer-mentions";
import type { SlashCommandEntry } from "@/lib/slash-catalog";
import type { SubagentProgress } from "@/stores/subagents";

export type ComposerAttachmentKind = "image" | "file" | "directory";
export type ComposerAttachmentSource = "browser" | "path" | "uploaded";
export type ComposerAttachmentStatus = "ready" | "uploading" | "processing" | "done" | "error";

export interface ComposerAttachment {
  id: string;
  source: ComposerAttachmentSource;
  path?: string;
  file?: File;
  name: string;
  kind: ComposerAttachmentKind;
  status: ComposerAttachmentStatus;
  size?: number;
  mimeType?: string;
  previewUrl?: string;
  uploadedPath?: string;
  uploadedName?: string;
  progress?: number;
  error?: string;
}

export interface ComposerModelSelection {
  model: string;
  provider?: string;
  providerName?: string;
  contextWindow?: number;
}

export interface ComposerContextUsage {
  used?: number;
  max?: number;
  percent?: number;
  model?: string;
  compressions?: number;
  estimated?: boolean;
}

export interface ComposerSessionTotals {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
}

export interface ComposerTelemetryProps {
  /** Whether the agent is actively streaming or executing tools. */
  running: boolean;
  /** Number of conversation turns (0 hides the ribbon when idle). */
  turns: number;
  /** Cumulative tool-call steps executed in this conversation. */
  steps: number;
  /** Tool-call steps executed in the currently active turn (distinct from historical cumulative `steps`). */
  currentTurnSteps?: number;
  /** True while the active turn is still waiting for the model's first output or provider response. */
  awaitingFirstOutput?: boolean;
  /** Turn start timestamp (ms) used for the live running stopwatch. */
  turnStartedAt?: number;
  /** Live session usage snapshot pushed by Core (`session.usage`). */
  sessionUsage?: SessionUsageResult | null;
  /** Fallback persisted session totals before live gateway usage arrives. */
  sessionTotals?: ComposerSessionTotals | null;
  /** Fallback tok/s from the latest assistant turn stats when idle. */
  fallbackAvgTps?: number;
  /** Context window usage rendered in the right-side context ring capsule. */
  contextUsage?: ComposerContextUsage | null;
  /** Context breakdown & `/compress` inspector wired to the capsule popover. */
  contextInspector?: ContextInspector;
  /** Allow `/compress` guidance in fallback summary when inspector is absent. */
  showCompressCommand?: boolean;
  /** Optional deterministic elapsed override (ms) for tests and previews. */
  elapsedMsOverride?: number;
}

export interface ComposerSubagentsProps {
  /** Gateway session ID owning the subagents (for steer/stop/continue RPCs). */
  sessionId?: string;
  /** Owning profile for cross-profile RPC scoping. */
  ownerProfile?: string | null;
  /** Current session's subagent entries (hidden when empty). */
  subagents: readonly SubagentProgress[];
  /** Callback to open a subagent's full conversation view (H273 plugs Layer 3 drill-down). */
  onOpenSubagentDetail?: (subagentId: string) => void;
  /** Currently open Layer 3 drill-down subagent ID (closes any open popover cleanly). */
  activeDetailId?: string | null;
}

export interface ComposerSubmitPayload {
  text: string;
  attachments: ComposerAttachment[];
  workspacePath?: string;
  modelSelection?: ComposerModelSelection;
  reasoningEffort?: ReasoningEffort;
  skillCommandNames?: string[];
  /**
   * 回复进行中提交时怎么送达：steer = 立即送达 agent（Enter 默认），
   * queue = 排到这次回复之后（Alt/Option+Enter）。空闲时忽略。
   */
  deliveryMode?: "steer" | "queue";
  /** True when the submitted prompt included voice dictation (STT) input. */
  fromVoice?: boolean;
}

export interface ComposerSubmitControls {
  updateAttachment(id: string, patch: Partial<ComposerAttachment>): void;
}

export interface ComposerLiveDraftSnapshot {
  text: string;
  attachments: ComposerAttachment[];
  version: number;
}

export interface ComposerDraftController {
  readDraft(): ComposerLiveDraftSnapshot;
  clearDraftIfVersion(version: number): void;
}

export interface ComposerModelPickerProps {
  /** Existing conversation whose own model has not been resolved or is switching. */
  sessionModelStatus?: "loading" | "failed" | "unrecorded" | "confirming" | "unknown" | "switching";
  onRetrySessionModel?: () => void;
  selected?: ComposerModelSelection | null;
  /** Deferred next-turn route change queued on the backend (`RouteView.pending`). */
  pendingRoute?: PendingRouteView | null;
  /** Whether the current conversation is actively running a turn (shows next-turn switch hint). */
  sessionBusy?: boolean;
  /** Owning profile scope so model options reset cleanly across profile switches. */
  profileScope?: string;
  /** Active profile default for a new conversation with no explicit model pick. */
  defaultSelection?: ComposerModelSelection | null;
  label?: string;
  loadOptions?: () => Promise<ModelOptionsResult>;
  /** Pre-fetched options from useModelOptions — prevents the picker from
   * showing a spinner on first open when the data is already in cache. */
  initialOptions?: ModelOptionsResult | null;
  onSelect?: (selection: ComposerModelSelection) => void | Promise<void>;
  /** ⌘↵ variant of onSelect — switches the current session AND persists the
   * choice as the global default for future sessions. When unset, ⌘↵
   * degrades to plain onSelect. */
  onSelectAndSetDefault?: (selection: ComposerModelSelection) => void | Promise<void>;
  /** Called when the user clicks "去设置" on an unconfigured provider card.
   * Host routes wire this to React Router navigation (/models#<provider>). */
  onConfigureProvider?: (providerId: string) => void;
  disabled?: boolean;
}

export interface ComposerSkillPickerProps {
  skills: SkillInfo[];
  loading?: boolean;
  error?: string;
  disabled?: boolean;
}

export interface ComposerSlashCatalogProps {
  commands: readonly SlashCommandEntry[];
  rawCatalog?: CommandsCatalogResult | null;
  loading?: boolean;
}

export interface ComposerMentionPickerProps {
  /** Backend file/folder/url completion for an "@…" word (complete.path RPC). */
  completePath: (word: string, workspacePath?: string) => Promise<SlashCompletionResult>;
  /** Past sessions, for `@session:` references. */
  sessions?: SessionSummary[];
  /** Profile prefix baked into `@session:<profile>/<id>` tokens (default "default"). */
  profile?: string;
  /** 智能体常驻对话里能 @ 的别的智能体。 */
  agents?: MentionAgent[];
  /** Whether the active workspace is a Git repository (controls @diff / @staged availability). */
  isGitRepo?: boolean;
  /** Optional directory listing fallback when complete.path is unavailable. */
  listWorkspaceEntries?: (dirPath: string) => Promise<Array<{ name: string; path: string; isDir: boolean }>>;
  disabled?: boolean;
}

export interface ComposerReasoningPickerProps {
  /** 当前展示的生效思考强度（含模型/档案继承值）；null 表示跟随模型默认。 */
  value: ReasoningEffortDisplay | null;
  /**
   * 用户在本会话或新对话显式手选的覆盖档位；null 表示当前处于「跟随默认」继承态。
   * 建会话、排队、重试仅发送显式覆盖，绝不将继承的全局/档案默认写成会话覆盖。
   * 省略时兼容旧调用方（回落到 `value`）。
   */
  override?: ReasoningEffortDisplay | null;
  onSelect: (effort: ReasoningEffort | null) => void | Promise<void>;
  disabled?: boolean;
  /** 显式声明当前模型是否支持思考深度调节；省略时结合模型能力元数据自动判断。 */
  supported?: boolean;
  /** 不支持或禁用时的补充说明文案。 */
  disabledReason?: string;
}

export interface ComposerSessionYoloProps {
  /** Per-session restart-free YOLO state synced via session.info / session.resume / config.set("yolo"). */
  sessionYolo: boolean;
  /** True when global YOLO (managed runtime flag or approvals.mode === "yolo") is active. */
  globalYolo: boolean;
  /** True while an RPC toggle is in flight. */
  busy: boolean;
  /** True when backend returned unsupported (-32601 / unknown key). */
  unsupported: boolean;
  /** True when session surface is read-only / mirrored (disables session-level toggle). */
  disabled?: boolean;
  onToggle: (nextEnabled: boolean) => void;
  onOpenGlobalSettings: () => void;
}

export interface ComposerLiveVoiceCallProps {
  visible: boolean;
  active: boolean;
  connecting?: boolean;
  disabled?: boolean;
  title?: string;
  onToggle: () => void;
}

export class ComposerAttachmentError extends Error {
  attachmentId?: string;

  constructor(message: string, attachmentId?: string) {
    super(message);
    this.name = "ComposerAttachmentError";
    this.attachmentId = attachmentId;
  }
}
