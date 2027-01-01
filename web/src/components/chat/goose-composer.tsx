import { isImeComposingKeyboardEvent } from "@/lib/shortcut-keys";
import { useImeComposition } from "@/hooks/use-ime-composition";
import { matchesAction } from "@/lib/keymap";
import { getShortcutHint } from "@/lib/shortcut-registry";
import { useComposerShortcuts } from "./use-composer-shortcuts";
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type ClipboardEvent, type DragEvent, type KeyboardEvent, type MutableRefObject, type ReactNode } from "react";
import { useAtomValue } from "jotai";
import { useNavigate } from "react-router-dom";
import {
  AiSkillsIcon,
  AiVoiceIcon,
  ChatStopIcon,
  CtrlCloseIcon,
  CtrlPlusIcon,
  DocFolderIcon,
  SysWarnIcon,
} from "@hermes/icons";
import { LoadingIndicator } from "@hermes/shared-ui";
import { isDemoEmbedMode } from "@/demo/flag";
import { fileNameFromPath } from "@/lib/composer-prompt";
import { classifyOperationError } from "@/lib/error-normalizer";
import { truncateMiddle } from "@/lib/truncate-middle";
import {
  buildSkillCommandText,
  extractBodyAfterLeadingSlashToken,
  filterComposerSkills,
  filterTopLevelSlashSkills,
  getLeadingSlashToken,
  getSkillNamespaceToken,
  replaceLeadingSlashToken,
  resolveComposerSkillCandidates,
  parseLeadingSlashCommand,
  type ComposerSkillCandidate,
} from "@/lib/composer-skills";
import {
  isBuiltinComposerCommandToken,
  parseBuiltinComposerCommand,
  resolveComposerSlashCandidates,
} from "@/lib/builtin-commands";
import {
  filterSlashCatalog,
  getSlashCatalogSkillRegistry,
  type SlashCommandEntry,
} from "@/lib/slash-catalog";
import {
  buildMentionReplacement,
  getActiveMentionToken,
  getMentionCandidates,
  type MentionCandidate,
} from "@/lib/composer-mentions";
import type { ContextInspector } from "@/hooks/use-context-inventory";
import { contextUsageRisk } from "@/lib/context-usage";
import {
  composerSubmitShortcutHint,
  shouldSubmitComposerKey,
  type ComposerSubmitShortcut,
} from "@/lib/composer-submit-shortcut";
import { canPersistQueuedAttachment } from "@/stores/composer-queue";
import { composerSubmitShortcutAtom } from "@/stores/ui";
import {
  sttEnabledFromConfig,
  voiceMaxRecordingSecondsFromConfig,
} from "@/lib/voice";
import { runWithComposerFocusRestore, smartJoinTranscript, useComposerVoice } from "./use-composer-voice";
import { useComposerRecall } from "./use-composer-recall";
import { hasAttachableDomDrag, useInternalDragGuard } from "./use-internal-drag-guard";
import { resolveExplicitReasoningEffort, type ReasoningEffort } from "@/lib/reasoning-effort";
import {
  createDroppedPathTracker, mergeAttachmentDrafts, resolvePostDropSnapshot,
  splitBrowserDroppedFiles, validateBrowserDroppedFiles, WEB_DIRECTORY_DROP_ERROR, type DroppedPathTracker,
} from "@/lib/dropped-paths";
import {
  normalizeWorkspacePath,
  readWorkspacePath,
  rememberWorkspaceProject,
  writeWorkspacePath,
} from "@/lib/workspaces";
import {
  ComposerAttachmentError,
  type ComposerAttachment,
  type ComposerContextUsage,
  type ComposerDraftController,
  type ComposerLiveVoiceCallProps,
  type ComposerMentionPickerProps,
  type ComposerModelPickerProps,
  type ComposerModelSelection,
  type ComposerReasoningPickerProps,
  type ComposerSessionYoloProps,
  type ComposerSkillPickerProps,
  type ComposerSlashCatalogProps,
  type ComposerSubagentsProps,
  type ComposerSubmitControls,
  type ComposerSubmitPayload,
  type ComposerTelemetryProps,
} from "./composer-types";
import { ComposerPeerCapsules } from "./composer-peer-capsules";
import { ComposerLiveVoiceButton } from "./composer-live-voice-button";
import type { RetryModelSwitchAction } from "./timeline/retry-model-switch-button";
import { ComposerYoloPill } from "./approval/composer-yolo-pill";
import {
  assemblePromptWithPastedTexts,
  AttachmentTray,
  attachmentIdentity,
  ComposerErrorMessage,
  ComposerModelSwitchErrorBanner,
  ComposerRecallHint,
  createFileAttachment,
  createPathAttachment,
  isAttachmentBusy,
  MAX_ATTACHMENT_BYTES,
  PendingRoutePills,
  revokeAttachmentPreview,
  uniquePaths,
  usePastedTextAttachments,
  VoiceRecordingCapsule,
  type ClosedModelSwitchFailure,
} from "./goose-composer-attachments";
import { extractModelSelectError, useComposerClassicMode } from "./use-composer-classic-mode";
export { ComposerErrorMessage };
import { freeSelectionProblem } from "@/lib/opencode-free-selection";
import { ContextIndicator, contextRiskText } from "./goose-composer-context";
import { SendIcon, StopIcon } from "./goose-composer-icons";
import {
  ModelPickerModal,
  modelButtonText,
} from "./goose-composer-model-picker";
import { WorkspacePickerModal } from "@/components/composer/workspace-picker";
import { CWD_BUSY_MESSAGE } from "@/lib/session-workspace";
import { UrlDialog } from "@/components/composer/url-dialog";
import { isSingleUrl, urlReferenceText } from "@/lib/composer-url";
import {
  handleComposerPaste,
  insertTextAtSelection,
  readClipboardImageAsFile,
} from "@/lib/clipboard-image";
import { downloadExternalImageFile } from "@/lib/transport";
import { runtime } from "@/lib/runtime";
import { ModelSelectionCancelled } from "@/lib/confirm-session-model";
import { RouteMismatchError } from "@/lib/session-route";
import { ComposerModelButton } from "./goose-composer-reasoning";
import { ComposerWorkspacePill } from "./composer-workspace-pill";
import { ComposerPopupPanels } from "./goose-composer-popups";
import { SessionControlBar } from "./session-control-bar";
import { useComposerModelOptions } from "./use-composer-model-options";
import { useSessionControl, type SessionControlController } from "@/hooks/use-session-control";
import { recordDetailComposerDeparture, useComposerSendLanding } from "./send-transition";
import s from "./goose-composer.module.css";

export interface ComposerHint {
  kbd?: string;
  label: string;
}

export function isComposerComposing({
  tracked,
  native,
}: {
  tracked: boolean;
  native: boolean;
}): boolean {
  return tracked || native;
}

interface GooseComposerProps {
  onSend?: (
    payload: ComposerSubmitPayload,
    controls: ComposerSubmitControls,
  ) => void | Promise<void>;
  onBeforeSend?: () => boolean;
  onStop?: () => void | Promise<void>;
  placeholder?: string;
  initial?: string;
  initialNonce?: number;
  initialAttachments?: ComposerAttachment[];
  autoFocus?: boolean;
  disabled?: boolean;
  loading?: boolean;
  busySubmitMode?: "queue" | "follow-up";
  showMeta?: boolean;
  compact?: boolean;
  /** Remove the lower corner radius when the composer sits flush with a page edge. */
  flushBottom?: boolean;
  /** "big" makes the composer the page hero: shows a header bar (label + char count
   * + context ring) and a row of empty-state hints; textarea is taller. */
  variant?: "default" | "big";
  /** Label shown on the left of the big-variant header bar. Default "新任务". */
  headerLabel?: string;
  /** Extra control after the big-variant header label (e.g. the new-chat profile picker). */
  headerExtra?: ReactNode;
  /** Empty-state hints shown when the textarea is empty. */
  hints?: ComposerHint[];
  /** Keyboard shortcut for submitting; defaults to the global composer setting. */
  submitShortcut?: ComposerSubmitShortcut;
  loadingPlaceholder?: string;
  /** Static placeholder prefix shown while loading (elapsed time lives in the telemetry ribbon). */
  loadingPlaceholderPrefix?: string;
  loadingTurnStartedAt?: number;
  modelPicker?: ComposerModelPickerProps;
  reasoningPicker?: ComposerReasoningPickerProps;
  skillPicker?: ComposerSkillPickerProps;
  slashCatalog?: ComposerSlashCatalogProps;
  mentionPicker?: ComposerMentionPickerProps;
  contextUsage?: ComposerContextUsage | null;
  contextInspector?: ContextInspector;
  telemetry?: ComposerTelemetryProps | null;
  subagents?: ComposerSubagentsProps | null;
  /** Optional injected goal/loop/heartbeat control state (auto-bound from live session when omitted). */
  sessionControl?: SessionControlController | null;
  onDraftChange?: (text: string) => void;
  /** Hide `/compress` affordances when the composer is not bound to an existing session. */
  showCompressCommand?: boolean;
  initialWorkspacePath?: string;
  /** Existing conversations use only the directory confirmed by Core. */
  sessionWorkspacePath?: string;
  /**
   * 改这个对话的工作目录（内核 session.cwd.set / session.workspace.move）。给了才能点工作区按钮换目录；
   * 回复进行中不发请求，直接提示先停止。
   */
  onChangeSessionWorkspace?: (path: string) => Promise<void>;
  /** 对话的工作目录在磁盘上已经不存在（被移走或删掉）。 */
  sessionWorkspaceMissing?: boolean;
  voiceConfig?: Record<string, unknown> | null;
  /** Target profile owning this session so voice transcription uses its STT config/keys. */
  voiceProfile?: string | null;
  /** Session id for consuming a pending home->detail composer FLIP snapshot on mount. */
  transitionSessionId?: string;
  /**
   * Stable draft scope key (e.g. route draft key or session id). Changing it resets
   * per-session draft/attachments/overlays in place without tearing down and remounting
   * the entire composer tree on every session switch.
   */
  draftScopeKey?: string;
  /** Imperative handle for route-mismatch recovery to read live edited draft & clear accepted version cleanly (P1-7). */
  draftControllerRef?: MutableRefObject<ComposerDraftController | null>;
  /** Chronological user messages in this session for ArrowUp/ArrowDown recall (1.2). */
  recallHistory?: readonly string[];
  /** Cancel a deferred next-turn model switch (0.1). */
  onCancelPendingRoute?: () => void | Promise<void>;
  /** Interrupt active retry backoff and switch immediately to the queued model (H319). */
  retryModelSwitch?: RetryModelSwitchAction;
  /** Deferred next-turn reasoning effort queued while a turn is running (0.1). */
  pendingReasoningEffort?: ReasoningEffort | "default" | null;
  /** Cancel a deferred next-turn reasoning effort switch (0.1). */
  onCancelPendingReasoning?: () => void | Promise<void>;
  /** Per-session restart-free approval / YOLO toggle rendered beside the model picker (H311). */
  sessionYolo?: ComposerSessionYoloProps | null;
  /** Full-duplex real-time voice call toggle rendered beside the dictation mic button (H340b). */
  liveVoiceCall?: ComposerLiveVoiceCallProps | null;
}

function messageFromError(error: unknown): string {
  return classifyOperationError(error, { domain: "connection", fallbackTitle: "操作失败，请稍后重试" }).title;
}

export function GooseComposer({
  onSend,
  onBeforeSend,
  onStop,
  placeholder,
  initial = "",
  initialNonce = 0,
  initialAttachments,
  autoFocus = false,
  disabled = false,
  loading = false,
  busySubmitMode,
  showMeta = true,
  compact = false,
  flushBottom = false,
  variant = "default",
  headerLabel = "新对话",
  headerExtra,
  loadingPlaceholder,
  loadingPlaceholderPrefix,
  hints,
  submitShortcut,
  modelPicker,
  reasoningPicker,
  skillPicker,
  slashCatalog,
  mentionPicker,
  contextUsage,
  contextInspector,
  telemetry,
  subagents,
  sessionControl,
  onDraftChange,
  showCompressCommand = true,
  initialWorkspacePath = "",
  sessionWorkspacePath,
  onChangeSessionWorkspace,
  sessionWorkspaceMissing = false,
  voiceConfig = null,
  voiceProfile = null,
  transitionSessionId,
  draftScopeKey,
  draftControllerRef,
  recallHistory,
  onCancelPendingRoute,
  retryModelSwitch,
  pendingReasoningEffort,
  onCancelPendingReasoning,
  sessionYolo,
  liveVoiceCall,
}: GooseComposerProps) {
  const composerBoxRef = useRef<HTMLDivElement>(null);
  useComposerSendLanding(composerBoxRef, transitionSessionId);
  const navigate = useNavigate();
  const configuredSubmitShortcut = useAtomValue(composerSubmitShortcutAtom);
  const effectiveSubmitShortcut = submitShortcut ?? configuredSubmitShortcut;
  const submitHint = composerSubmitShortcutHint(effectiveSubmitShortcut);
  const isBig = variant === "big";
  const [activeDraftScope, setActiveDraftScope] = useState(draftScopeKey);
  const [value, setDraftValue] = useState(initial);
  const draftRevision = useRef(0);
  const setValue = useCallback((text: string) => {
    draftRevision.current += 1;
    setDraftValue(text);
  }, []);
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const pasted = usePastedTextAttachments(draftRevision);
  const pastedTexts = pasted.items;
  const [selectionStart, setSelectionStart] = useState(initial.length);
  const [selectionEnd, setSelectionEnd] = useState(initial.length);
  const [selectedWorkspace, setWorkspacePath] = useState(
    () => sessionWorkspacePath ?? (normalizeWorkspacePath(initialWorkspacePath) || readWorkspacePath()),
  );
  const workspacePath = sessionWorkspacePath ?? selectedWorkspace;
  const workspaceName = fileNameFromPath(workspacePath) || workspacePath;
  const [submitError, setSubmitError] = useState("");
  const [workspacePickerOpen, setWorkspacePickerOpen] = useState(false);
  const [workspaceError, setWorkspaceError] = useState("");
  // 回复中点文件夹按钮留下的“请先停止”，在停止（或回复结束）后就过时了，不再留着。
  useEffect(() => {
    if (!loading) setWorkspaceError((current) => (current === CWD_BUSY_MESSAGE ? "" : current));
  }, [loading]);
  const [workspaceChanging, setWorkspaceChanging] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const modelOpenRef = useRef(modelOpen);
  modelOpenRef.current = modelOpen;
  const modelOpenSeqRef = useRef(0);
  const modelSwitchSeqRef = useRef(0);
  const modelSwitchPending = useRef(false);
  const sendAfterModelSwitch = useRef<(() => Promise<void>) | null>(null);
  const [closedModelError, setClosedModelError] = useState<ClosedModelSwitchFailure | null>(null);
  const [modelSearch, setModelSearch] = useState("");
  const [failedProvider, setFailedProvider] = useState<string>();
  const [switchingModel, setSwitchingModel] = useState(false);
  const [selectedSkill, setSelectedSkill] = useState<ComposerSkillCandidate | null>(null);
  const [skillActiveIndex, setSkillActiveIndex] = useState(0);
  const [dismissedSlashToken, setDismissedSlashToken] = useState("");
  const [mentionCandidates, setMentionCandidates] = useState<MentionCandidate[]>([]);
  const [mentionActiveIndex, setMentionActiveIndex] = useState(0);
  const [mentionLoading, setMentionLoading] = useState(false);
  const [dismissedMentionToken, setDismissedMentionToken] = useState("");
  const [urlDialog, setUrlDialog] = useState<{ url: string; start: number; end: number } | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const mentionReqIdRef = useRef(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const slashListRef = useRef<HTMLDivElement>(null);
  const mentionListRef = useRef<HTMLDivElement>(null);
  const { imeComposingRef, handleCompositionStart, handleCompositionEnd } = useImeComposition();
  const valueRef = useRef(initial);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const attachmentsRef = useRef<ComposerAttachment[]>([]);
  const selectedModelRef = useRef<ComposerModelSelection | null>(modelPicker?.selected ?? null);
  const dragDepthRef = useRef(0);
  const { isInternalDrag, resetInternalDrag } = useInternalDragGuard();
  const draftScopeKeyRef = useRef(draftScopeKey);
  const draftScopeEpochRef = useRef(0);
  const [hasPendingDrops, setHasPendingDrops] = useState(false);
  const dropTrackerRef = useRef<DroppedPathTracker | null>(null);
  if (!dropTrackerRef.current) dropTrackerRef.current = createDroppedPathTracker(setHasPendingDrops);
  const pendingSubmissions = useRef(new Map<number, ReadonlySet<string>>());
  const voiceInputOriginRef = useRef(false);
  const [pendingDrafts, setPendingDrafts] = useState(pendingSubmissions.current);
  const sttEnabled = sttEnabledFromConfig(voiceConfig);
  const maxRecordingSeconds = voiceMaxRecordingSecondsFromConfig(voiceConfig);
  const controlsDisabled = disabled || loading;
  const canModifyAttachments = !disabled && (!loading || Boolean(busySubmitMode));

  const focusTextareaAt = useCallback((cursor: number, selectionEndPos = cursor) => {
    window.requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus();
      textarea.setSelectionRange(cursor, selectionEndPos);
      setSelectionStart(cursor);
      setSelectionEnd(selectionEndPos);
    });
  }, []);

  const insertTranscript = useCallback((transcript: string) => {
    if (!transcript.trim()) return;
    const current = valueRef.current;
    const textarea = textareaRef.current;
    const rawStart = textarea?.selectionStart ?? selectionStart;
    const rawEnd = textarea?.selectionEnd ?? selectionEnd;
    const start = Math.max(0, Math.min(rawStart, current.length));
    const end = Math.max(start, Math.min(rawEnd, current.length));
    const joined = smartJoinTranscript(current.slice(0, start), transcript, current.slice(end));
    if (joined.text === current) return;

    valueRef.current = joined.text; voiceInputOriginRef.current = true; setValue(joined.text);
    setDismissedSlashToken("");
    focusTextareaAt(joined.cursor);
  }, [focusTextareaAt, selectionEnd, selectionStart, setValue]);

  const liveVoiceActive = Boolean(liveVoiceCall?.active);
  const {
    voiceStatus, voiceElapsedSeconds, voiceWaveSamples, voiceCancelArmed,
    stopVoiceRecording, cancelVoiceRecording, micPointerHandlers,
    resetForScopeChange: resetVoiceForScopeChange,
  } = useComposerVoice({
    controlsDisabled: disabled || liveVoiceActive,
    sttEnabled, maxRecordingSeconds, voiceProfile,
    draftScopeKey, draftScopeKeyRef, draftScopeEpochRef, insertTranscript, setSubmitError,
  });
  useEffect(() => { if (liveVoiceActive) cancelVoiceRecording(); }, [cancelVoiceRecording, liveVoiceActive]);

  const recall = useComposerRecall({ history: recallHistory, draftScopeKey });
  const isRecallingRef = useRef(false);
  isRecallingRef.current = recall.isRecalling;

  // 切换会话时原地同步草稿状态，避免卸载重挂整棵 Composer 组件树。
  // 同步递增 draftRevision / draftScopeEpoch / voiceSession，使切换前在途的
  // 发送回调与语音转写结果在落回时全部失效，防止串草稿或误清新会话草稿。
  const scopeChangedInRender = draftScopeKey !== undefined && draftScopeKey !== activeDraftScope;
  if (scopeChangedInRender) {
    setActiveDraftScope(draftScopeKey);
    draftScopeKeyRef.current = draftScopeKey;
    draftScopeEpochRef.current += 1;
    draftRevision.current += 1;
    mentionReqIdRef.current += 1;
    modelSwitchSeqRef.current += 1;
    modelSwitchPending.current = false;
    sendAfterModelSwitch.current = null;
    valueRef.current = initial;
    setDraftValue(initial); voiceInputOriginRef.current = false; setSelectionStart(initial.length);
    setSelectionEnd(initial.length);
    attachmentsRef.current = [];
    setAttachments([]);
    dropTrackerRef.current.reset();
    pasted.clear();
    setSubmitError("");
    setWorkspaceError("");
    setWorkspacePickerOpen(false);
    modelOpenRef.current = false;
    setModelOpen(false);
    setSwitchingModel(false);
    setFailedProvider(undefined);
    setClosedModelError(null);
    setSelectedSkill(null);
    setDismissedSlashToken("");
    setDismissedMentionToken("");
    setUrlDialog(null);
    setMentionCandidates([]);
    resetVoiceForScopeChange();
    if (pendingSubmissions.current.size > 0) {
      pendingSubmissions.current = new Map();
      setPendingDrafts(pendingSubmissions.current);
    }
  }
  const availableAttachments = pendingDrafts.size
    ? attachments.filter((item) => !Array.from(pendingDrafts.values()).some((ids) => ids.has(item.id)))
    : attachments;
  const hasProcessingAttachment = availableAttachments.some(isAttachmentBusy);
  const contextRisk = contextUsageRisk(contextUsage);
  const contextWarning = contextRiskText(contextRisk, loading);
  const modelPickerDisabled = disabled || Boolean(modelPicker?.disabled);
  const {
    modelOptions,
    modelLoading,
    modelRefreshing,
    modelError,
    setModelError,
    fetchModelOptions,
    loadModelOptions,
    refreshOnPickerOpen,
  } = useComposerModelOptions({
    initialOptions: modelPicker?.initialOptions ?? null,
    loadOptions: modelPicker?.loadOptions,
    disabled: modelPickerDisabled,
    pickerOpen: modelOpen,
    scopeKey: modelPicker?.profileScope ?? voiceProfile ?? undefined,
  });
  if (scopeChangedInRender && modelError) {
    setModelError("");
  }
  const baseSubmitText = selectedSkill
    ? buildSkillCommandText(selectedSkill.commandToken, value)
    : value.trim();
  const submitText = assemblePromptWithPastedTexts(baseSubmitText, pastedTexts);
  const displayedTextLength = value.length;
  const builtinCommand = showCompressCommand ? parseBuiltinComposerCommand(submitText) : null;
  const isBtwCommand = builtinCommand?.name === "btw";
  const isBtwReady = isBtwCommand && Boolean(builtinCommand?.arg.trim());
  const busyQueueMode = loading && busySubmitMode === "queue";
  const queueing = busyQueueMode && !builtinCommand;
  const slashName = queueing ? parseLeadingSlashCommand(submitText)?.name : undefined;
  // 回复进行中，纯文字消息默认「立即发送」（steer）；带附件或斜杠指令只能排队。
  const steerable = queueing && !availableAttachments.length && Boolean(submitText) && !submitText.startsWith("/");
  let queueHint = "";
  if ((variant !== "big" || loading) && (pendingDrafts.has(draftRevision.current) || (pendingDrafts.size > 0 && !queueing && !isBtwReady))) {
    queueHint = "上一条还在发送，请稍等。";
  } else if (isBtwCommand && !builtinCommand?.arg.trim()) {
    queueHint = "请输入侧边提问内容，例如 /btw 这个报错什么意思";
  } else if (isBtwCommand && (availableAttachments.length > 0 || pastedTexts.length > 0)) {
    queueHint = "侧边提问不能带附件，请先移除附件。";
  } else if (busyQueueMode && !queueing && !isBtwCommand && availableAttachments.length) {
    queueHint = "压缩指令不能带附件，请先移除附件。";
  } else if (slashName && !slashName.includes("/")) {
    queueHint = "请等这次回复结束后再发送这个指令。";
  } else if (queueing && availableAttachments.some((item) => !canPersistQueuedAttachment(item))) {
    queueHint = "这个附件无法排队发送，请等这次回复结束后再发。";
  }
  const sessionModelStatus = modelPicker?.sessionModelStatus;
  const visibleModelOptions = useMemo(() => {
    if (!sessionModelStatus || !modelOptions) return modelOptions;
    // The catalogue is global. It cannot identify an existing conversation's model.
    return { ...modelOptions, model: undefined, provider: undefined };
  }, [modelOptions, sessionModelStatus]);
  const confirmingModel = sessionModelStatus === "confirming";
  const switchingSessionModel = sessionModelStatus === "switching";
  const routeBlocked =
    !isBtwReady && (
      switchingSessionModel ||
      sessionModelStatus === "unknown" ||
      sessionModelStatus === "failed"
    );
  const submitLabel = isBtwReady ? "侧边提问"
    : switchingSessionModel ? "正在切换模型…"
    : confirmingModel ? "正在确认这个对话的模型…"
    : steerable ? "立即发送" : queueing ? "排队发送" : "发送消息";
  const savedDefault = modelPicker?.defaultSelection;
  const knownRoute = modelPicker?.selected
    ?? (modelOptions && savedDefault?.provider && savedDefault.model ? savedDefault : visibleModelOptions);
  const routeProblem = freeSelectionProblem(
    knownRoute?.provider,
    knownRoute?.model,
    modelOptions,
  );
  const canSendBase =
    !disabled && (!loading || Boolean(busySubmitMode) || isBtwReady) && !queueHint &&
    !hasProcessingAttachment && (!routeProblem || isBtwReady) && !routeBlocked;
  const canSend =
    (submitText.length > 0 || availableAttachments.length > 0 || hasPendingDrops) && canSendBase;
  // Two-tier slash palette: typing "/" lists top-level commands (/skill,
  // /compress) via slashToken (command mode); typing "/skill <name>" lists the
  // skill catalog via skillToken (skill mode). The two tokens are disjoint by
  // caret position, so at most one is active at a time.
  const slashToken = useMemo(
    () => selectedSkill ? null : getLeadingSlashToken(value, selectionStart, selectionEnd),
    [selectionEnd, selectionStart, selectedSkill, value],
  );
  const skillToken = useMemo(
    () => selectedSkill ? null : getSkillNamespaceToken(value, selectionStart, selectionEnd),
    [selectionEnd, selectionStart, selectedSkill, value],
  );
  const activeToken = skillToken ?? slashToken;
  // A built-in slash command (e.g. /compress) is handled client-side on submit,
  // so keep the picker out of its way — otherwise Enter could select a fuzzy
  // match instead of running the command.
  const builtinSlash = useMemo(
    () => Boolean(
      showCompressCommand &&
      slashToken &&
      isBuiltinComposerCommandToken(slashToken.token),
    ),
    [showCompressCommand, slashToken],
  );
  const skillsAvailable = Boolean(skillPicker && !skillPicker.disabled);
  const slashSkillRegistry = useMemo(
    () => getSlashCatalogSkillRegistry(slashCatalog?.commands, slashCatalog?.rawCatalog),
    [slashCatalog?.commands, slashCatalog?.rawCatalog],
  );
  const dispatchableSkillTokens = useMemo(
    () => (skillPicker
      ? resolveComposerSkillCandidates(skillPicker.skills, slashSkillRegistry).map((item) => item.commandToken)
      : undefined),
    [skillPicker, slashSkillRegistry],
  );
  const skillCandidates = useMemo(() => {
    if (!skillsAvailable || !skillPicker) return [];
    if (skillToken) {
      return filterComposerSkills(skillPicker.skills, skillToken.query, 30, slashSkillRegistry);
    }
    if (slashToken && !builtinSlash) {
      return filterTopLevelSlashSkills(skillPicker.skills, slashToken.query, 12, slashSkillRegistry);
    }
    return [];
  }, [builtinSlash, skillPicker, skillToken, skillsAvailable, slashSkillRegistry, slashToken]);
  // Command mode only: rank top-level commands (from Core's commands.catalog when
  // wired, else built-in fallback). A fully-typed "/compress" sets builtinSlash,
  // the panel closes, and Enter runs the command immediately.
  const commandCandidates = useMemo<SlashCommandEntry[]>(() => {
    if (skillToken || !slashToken || builtinSlash) return [];
    return resolveComposerSlashCandidates({
      query: slashToken.query,
      loading,
      showCompressCommand,
      skillsAvailable,
      catalogCommands: slashCatalog?.commands,
      filterCatalog: slashCatalog ? (cmds, q) => filterSlashCatalog(cmds as readonly SlashCommandEntry[], q) : undefined,
    }) as SlashCommandEntry[];
  }, [builtinSlash, loading, showCompressCommand, skillsAvailable, skillToken, slashCatalog, slashToken]);
  const totalCandidates = commandCandidates.length + skillCandidates.length;
  const skillPanelOpen = Boolean(
    activeToken &&
    !builtinSlash &&
    !disabled &&
    (!loading || commandCandidates.length > 0) &&
    dismissedSlashToken !== activeToken.token &&
    (commandCandidates.length > 0 || skillCandidates.length > 0 || (skillToken && skillsAvailable && !loading)),
  );

  // `@` inline references (files / folders / url / past sessions). The token may
  // appear mid-text, so it is tracked independently of the leading slash command
  // and stays available even while a skill chip is selected.
  const mentionToken = useMemo(
    () => mentionPicker && !mentionPicker.disabled && selectionStart === selectionEnd
      ? getActiveMentionToken(value, selectionStart)
      : null,
    [mentionPicker, selectionEnd, selectionStart, value],
  );
  const mentionTokenKey = mentionToken ? `${mentionToken.start}:${mentionToken.query}` : "";
  const mentionPanelOpen = Boolean(
    mentionToken &&
    !controlsDisabled &&
    dismissedMentionToken !== mentionTokenKey &&
    (mentionCandidates.length > 0 || mentionLoading),
  );

  const resolvedPlaceholder = selectedSkill
    ? `继续描述给 ${selectedSkill.displayName} 的任务…`
    : placeholder ?? `发送消息，${submitHint}…`;

  // Make `initial` reactive so external prefill (e.g. quick-start recipes or failed-notice edit merge)
  // takes effect after mount and clears stale folded paste cards without disturbing manual pastes.
  const prevInitialRef = useRef({ initial, initialNonce });
  useEffect(() => {
    const prev = prevInitialRef.current;
    const isExternalOverride =
      (initialNonce > 0 && initialNonce !== prev.initialNonce) ||
      (initial !== prev.initial && initial !== valueRef.current);
    prevInitialRef.current = { initial, initialNonce };
    if (isExternalOverride) { pasted.clear(); voiceInputOriginRef.current = false; }
    recall.resetRecall();
    isRecallingRef.current = false;
    setValue(initial);
    setSelectedSkill(null);
    setSelectionStart(initial.length);
    setSelectionEnd(initial.length);
    if (initial) {
      window.requestAnimationFrame(() => {
        const ta = textareaRef.current;
        if (!ta || document.activeElement?.closest('[aria-modal="true"]')) return;
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial, initialNonce]);

  const classicMode = useComposerClassicMode({
    loading, disabled, onStop, isBig, value, draftScopeKey, imeComposingRef, textareaRef,
    hasActiveComposerOverlay: skillPanelOpen || mentionPanelOpen || modelOpen || workspacePickerOpen || Boolean(urlDialog) || voiceStatus !== "idle" || recall.isRecalling,
  });

  useEffect(() => {
    if (autoFocus && !isDemoEmbedMode()) textareaRef.current?.focus();
  }, [autoFocus]);

  useEffect(() => {
    const nextPath = normalizeWorkspacePath(initialWorkspacePath);
    if (!nextPath) return;
    setWorkspacePath(nextPath);
    writeWorkspacePath(nextPath);
    rememberWorkspaceProject(nextPath);
  }, [initialWorkspacePath]);

  useEffect(() => {
    valueRef.current = value; if (!value.trim()) voiceInputOriginRef.current = false; if (!isRecallingRef.current) onDraftChange?.(value);
  }, [onDraftChange, value]);


  useEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);

  const resetHeightAfterSendRef = useRef(classicMode.resetHeightAfterSend);
  resetHeightAfterSendRef.current = classicMode.resetHeightAfterSend;

  useEffect(() => {
    if (!draftControllerRef) return;
    draftControllerRef.current = {
      readDraft: () => ({
        text: assemblePromptWithPastedTexts(valueRef.current, pasted.ref.current),
        attachments: [...attachmentsRef.current],
        version: draftRevision.current,
      }),
      clearDraftIfVersion: (acceptedVersion: number) => {
        if (draftRevision.current !== acceptedVersion) return;
        valueRef.current = ""; voiceInputOriginRef.current = false; setDraftValue("");
        resetHeightAfterSendRef.current();
        setSelectedSkill(null);
        setSelectionStart(0);
        setSelectionEnd(0);
        setSubmitError("");
        pasted.clear();
        attachmentsRef.current = [];
        dropTrackerRef.current?.reset();
        setAttachments((current) => {
          current.forEach(revokeAttachmentPreview);
          return [];
        });
        draftRevision.current += 1;
      },
    };
    return () => {
      draftControllerRef.current = null;
    };
  }, [draftControllerRef, pasted.clear, pasted.ref]);

  useEffect(() => {
    selectedModelRef.current = modelPicker?.selected ?? null;
  }, [modelPicker?.selected]);

  useEffect(() => () => {
    dropTrackerRef.current?.reset(true);
    attachmentsRef.current.forEach(revokeAttachmentPreview);
  }, []);

  useEffect(() => {
    if (modelPickerDisabled) setModelOpen(false);
  }, [modelPickerDisabled]);

  useEffect(() => {
    if (!controlsDisabled) return;
    setWorkspacePickerOpen(false);
    setDismissedSlashToken("");
    setDismissedMentionToken("");
  }, [controlsDisabled]);

  useEffect(() => {
    if (canModifyAttachments) return;
    setDragActive(false);
    dragDepthRef.current = 0;
  }, [canModifyAttachments]);

  useEffect(() => {
    setSkillActiveIndex(0);
  }, [activeToken?.token, commandCandidates.length, skillCandidates.length]);

  useEffect(() => {
    if (!skillPanelOpen) return;
    const activeEl = slashListRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    activeEl?.scrollIntoView?.({ block: "nearest" });
  }, [skillActiveIndex, skillPanelOpen]);

  useEffect(() => {
    if (!mentionPanelOpen) return;
    const activeEl = mentionListRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    activeEl?.scrollIntoView?.({ block: "nearest" });
  }, [mentionActiveIndex, mentionPanelOpen]);

  // Keep the latest mentionPicker in a ref so the fetch effect can depend only
  // on the token (the parent recreates the picker object every render).
  const mentionPickerRef = useRef(mentionPicker);
  useEffect(() => {
    mentionPickerRef.current = mentionPicker;
  });

  // Fetch `@` completion candidates for the active token (debounced; stale
  // responses dropped via a monotonically increasing request id).
  const mentionIsGitRepo = mentionPicker?.isGitRepo;
  const trimmedWorkspace = workspacePath.trim() || undefined;
  useEffect(() => {
    setMentionActiveIndex(0);
    const picker = mentionPickerRef.current;
    if (!mentionTokenKey || !picker || picker.disabled) {
      setMentionCandidates([]);
      setMentionLoading(false);
      return;
    }
    const reqId = (mentionReqIdRef.current += 1);
    setMentionLoading(true);
    // mentionTokenKey is `${start}:${query}`; the query may itself contain ":".
    const query = mentionTokenKey.slice(mentionTokenKey.indexOf(":") + 1);
    const source = {
      completePath: picker.completePath,
      sessions: picker.sessions,
      profile: picker.profile,
      agents: picker.agents,
      workspacePath: trimmedWorkspace,
      isGitRepo: picker.isGitRepo,
      listWorkspaceEntries: picker.listWorkspaceEntries,
    };
    const timer = setTimeout(() => {
      void getMentionCandidates(query, source).then((candidates) => {
        if (mentionReqIdRef.current !== reqId) return;
        setMentionCandidates(candidates);
        setMentionLoading(false);
      });
    }, 120);
    return () => clearTimeout(timer);
  }, [mentionTokenKey, trimmedWorkspace, mentionIsGitRepo]);

  // Picker now groups candidates internally (configured / recent / MoA)
  // from the catalog + usage log. Composer just hands it the raw
  // model.options payload and stays out of the way.

  const appendAttachmentDrafts = useCallback((drafts: ComposerAttachment[]) => {
    if (!drafts.length) return;
    const { next, additions } = mergeAttachmentDrafts(attachmentsRef.current, drafts, attachmentIdentity, revokeAttachmentPreview);
    if (!additions.length) return;
    attachmentsRef.current = next;
    draftRevision.current += 1;
    setAttachments((current) => mergeAttachmentDrafts(current, additions, attachmentIdentity).next);
  }, []);

  const lastAttachmentPrefill = useRef<number | null>(null);
  useEffect(() => {
    if (!initialAttachments?.length || lastAttachmentPrefill.current === initialNonce) return;
    lastAttachmentPrefill.current = initialNonce;
    appendAttachmentDrafts(initialAttachments);
  }, [appendAttachmentDrafts, initialAttachments, initialNonce]);

  const addPathAttachments = useCallback((paths: string[]) => {
    const nextPaths = uniquePaths(paths);
    if (!nextPaths.length) return;
    setSubmitError("");
    const capturedEpoch = draftScopeEpochRef.current;
    dropTrackerRef.current?.enqueue(
      nextPaths,
      (dirs) => appendAttachmentDrafts(nextPaths.map((path, index) => createPathAttachment(path, index, { isDirectory: dirs.has(path) }))),
      () => draftScopeEpochRef.current === capturedEpoch,
    );
  }, [appendAttachmentDrafts]);

  const addBrowserFiles = useCallback((files: File[] | FileList, extraError?: string) => {
    const { accepted, error } = validateBrowserDroppedFiles(files, MAX_ATTACHMENT_BYTES, extraError);
    setSubmitError(error);
    appendAttachmentDrafts(accepted.map((file, index) => createFileAttachment(file, index)));
  }, [appendAttachmentDrafts]);

  useEffect(() => {
    const onFileDrop = window.hermesDesktop?.onFileDrop;
    if (!onFileDrop) return;

    return onFileDrop((payload) => {
      if (payload.phase === "leave") {
        dragDepthRef.current = 0;
        setDragActive(false);
        return;
      }

      if (payload.paths.length > 0) {
        resetInternalDrag();
      }

      if (!canModifyAttachments || isInternalDrag()) {
        dragDepthRef.current = 0;
        setDragActive(false);
        if (payload.phase === "drop" && canModifyAttachments && payload.paths.length) {
          addPathAttachments(payload.paths);
        }
        return;
      }

      if (payload.phase === "enter" || payload.phase === "over") {
        setDragActive(true);
        return;
      }

      if (payload.phase === "drop") {
        dragDepthRef.current = 0;
        setDragActive(false);
        if (payload.paths.length) {
          addPathAttachments(payload.paths);
        } else {
          setSubmitError("没能读取拖入的文件，请点 + 按钮添加附件。");
        }
      }
    });
  }, [addPathAttachments, canModifyAttachments, isInternalDrag, resetInternalDrag]);

  const pickFiles = async () => {
    if (!canModifyAttachments) return;
    setSubmitError("");
    try {
      if (window.hermesDesktop?.pickFiles) {
        const result = await window.hermesDesktop.pickFiles();
        if (!result.canceled) addPathAttachments(result.paths);
        return;
      }
      fileInputRef.current?.click();
    } catch (error) {
      setSubmitError(messageFromError(error));
    }
  };
  useComposerShortcuts(textareaRef, canModifyAttachments ? pickFiles : undefined, loading ? onStop : undefined);
  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    if (canModifyAttachments && event.target.files) {
      addBrowserFiles(event.target.files);
    }
    event.target.value = "";
  };

  const attachImageFromUrl = async (imageUrl: string) => {
    if (!canModifyAttachments) return;
    setSubmitError("");
    const file = await downloadExternalImageFile(imageUrl);
    addBrowserFiles([file]);
    setUrlDialog(null);
  };

  const changeSessionWorkspace = async (path: string) => {
    const nextPath = normalizeWorkspacePath(path);
    if (!nextPath || !onChangeSessionWorkspace || nextPath === normalizeWorkspacePath(sessionWorkspacePath)) return;
    setWorkspaceChanging(true);
    setWorkspaceError("");
    try {
      await onChangeSessionWorkspace(nextPath);
    } catch (error) {
      setWorkspaceError(messageFromError(error));
    } finally {
      setWorkspaceChanging(false);
    }
  };

  const applyWorkspacePath = (path: string) => {
    // 已有对话：选的是这个对话的新工作目录，经内核改。
    if (sessionWorkspacePath !== undefined) {
      void changeSessionWorkspace(path);
      return;
    }
    const nextPath = normalizeWorkspacePath(path);
    if (!nextPath) return;
    setWorkspacePath(nextPath);
    writeWorkspacePath(nextPath);
    rememberWorkspaceProject(nextPath);
  };

  const clearWorkspacePath = () => {
    if (controlsDisabled) return;
    setSubmitError("");
    setWorkspacePath("");
    writeWorkspacePath("");
    setWorkspacePickerOpen(false);
  };

  // 已有对话的“更改工作目录”：回复进行中内核会拒绝，这里先拦下并说明原因（参照官方）。
  const pickSessionWorkspace = async () => {
    if (!onChangeSessionWorkspace || workspaceChanging) return;
    if (loading) {
      setWorkspaceError(CWD_BUSY_MESSAGE);
      return;
    }
    if (disabled) return;
    setWorkspaceError("");
    try {
      if (!runtime.isRemote() && window.hermesDesktop?.pickDirectory) {
        const result = await window.hermesDesktop.pickDirectory();
        if (!result.canceled) await changeSessionWorkspace(result.paths[0] ?? "");
        return;
      }
      setWorkspacePickerOpen(true);
    } catch (error) {
      setWorkspaceError(messageFromError(error));
    }
  };

  const pickWorkspace = async () => {
    if (controlsDisabled) return;
    setSubmitError("");
    try {
      if (runtime.isRemote()) {
        // A native folder picker can only see this Mac/PC. In remote mode the
        // workspace is a server path, so use the target-backed browser/manual
        // path dialog instead.
        setWorkspacePickerOpen(true);
        return;
      }
      if (window.hermesDesktop?.pickDirectory) {
        const result = await window.hermesDesktop.pickDirectory();
        if (!result.canceled) applyWorkspacePath(result.paths[0] ?? "");
        return;
      }
      setWorkspacePickerOpen(true);
    } catch (error) {
      setSubmitError(messageFromError(error));
    }
  };

  const removeAttachment = (id: string) => {
    if (attachmentsRef.current.some((item) => item.id === id)) {
      attachmentsRef.current = attachmentsRef.current.filter((item) => item.id !== id);
      draftRevision.current += 1;
    }
    setAttachments((current) => {
      const target = current.find((item) => item.id === id);
      if (target) revokeAttachmentPreview(target);
      return current.filter((item) => item.id !== id);
    });
  };

  const retryAttachment = (id: string) => {
    setAttachments((current) =>
      current.map((item) =>
        item.id === id ? { ...item, status: "ready", error: undefined, progress: undefined } : item,
      ),
    );
    setSubmitError("");
    window.requestAnimationFrame(() => { void sendRef.current(); });
  };

  const expandPastedText = (id: string) => {
    const target = pasted.take(id);
    if (!target) return;
    const current = valueRef.current;
    const textarea = textareaRef.current;
    const start = Math.max(0, Math.min(textarea?.selectionStart ?? selectionStart, current.length));
    const end = Math.max(start, Math.min(textarea?.selectionEnd ?? selectionEnd, current.length));
    const next = insertTextAtSelection(current, start, end, target.text);
    valueRef.current = next.text;
    setValue(next.text);
    focusTextareaAt(next.cursor);
  };
  const removePastedText = pasted.remove;

  const markAttachmentsProcessing = (ids: ReadonlySet<string>) => {
    setAttachments((current) =>
      current.map((item) => !ids.has(item.id) ? item : ({
        ...item,
        status: isAttachmentBusy(item) ? item.status : "processing",
        error: undefined,
        progress: item.status === "uploading" ? item.progress : undefined,
      })),
    );
  };

  const restoreAttachmentState = (error: unknown, submittedIds: ReadonlySet<string>) => {
    const isRouteMismatch = error instanceof RouteMismatchError;
    const message = messageFromError(error);
    const failedId = error instanceof ComposerAttachmentError ? error.attachmentId : undefined;
    setAttachments((current) => current.map((item) => {
      if (!submittedIds.has(item.id)) return item;
      return item.id === failedId
        ? { ...item, status: "error", error: message }
        : { ...item, status: "ready", error: undefined, progress: undefined };
    }));
    // RouteMismatchBanner renders the inline 2-button recovery UI cleanly.
    if (!isRouteMismatch) setSubmitError(message);
  };

  const updateAttachment: ComposerSubmitControls["updateAttachment"] = (id, patch) => {
    setAttachments((current) =>
      current.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    );
  };

  const syncTextareaSelection = () => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    setSelectionStart(textarea.selectionStart);
    setSelectionEnd(textarea.selectionEnd);
  };

  const commitSkillSelection = (candidate: ComposerSkillCandidate) => {
    if (!activeToken) return;
    const next = extractBodyAfterLeadingSlashToken(value, activeToken);
    setSelectedSkill(candidate);
    setValue(next.text);
    setDismissedSlashToken("");
    focusTextareaAt(next.cursor);
  };

  const commitMentionSelection = (candidate: MentionCandidate) => {
    if (!mentionToken) return;
    const next = buildMentionReplacement(value, mentionToken, candidate);
    setValue(next.text);
    setDismissedMentionToken("");
    focusTextareaAt(next.cursor);
  };

  const explicitReasoningEffort = resolveExplicitReasoningEffort(reasoningPicker);

  const liveControlSessionId =
    !isBig && sessionControl === undefined
      ? (subagents?.sessionId || transitionSessionId)
      : undefined;
  const liveControlSessionIdRef = useRef(liveControlSessionId);
  liveControlSessionIdRef.current = liveControlSessionId;
  const dispatchSessionControlSend = useCallback(
    async (dispatch: { sessionId: string; message: string; display?: string | null }) => {
      if (dispatch.sessionId !== (liveControlSessionIdRef.current?.trim() || "")) return;
      if (!onSend || disabled) {
        throw new Error("当前会话暂无法发送续跑指令");
      }
      if (onBeforeSend && onBeforeSend() === false) {
        throw new Error("当前会话暂不支持立即发送续跑指令");
      }
      if (loading && !busySubmitMode) {
        throw new Error("当前回复正在进行中，目标状态已恢复，请待本轮结束后继续");
      }
      const payload: ComposerSubmitPayload = {
        text: dispatch.message,
        attachments: [],
        workspacePath: workspacePath.trim() || undefined,
        modelSelection: selectedModelRef.current ?? undefined,
        reasoningEffort: explicitReasoningEffort,
        ...(loading && busySubmitMode ? { deliveryMode: "queue" } : {}),
      };
      await onSend(payload, { updateAttachment: () => {} });
      return loading && busySubmitMode
        ? { feedback: "已恢复目标，已加入队列待本轮结束后自动续跑" }
        : undefined;
    },
    [busySubmitMode, disabled, explicitReasoningEffort, loading, onBeforeSend, onSend, workspacePath],
  );
  const internalSessionControl = useSessionControl({
    sessionId: liveControlSessionId,
    ownerProfile: subagents?.ownerProfile ?? voiceProfile,
    enabled: Boolean(liveControlSessionId),
    onDispatchSend: dispatchSessionControlSend,
  });
  const activeSessionControl = sessionControl !== undefined ? sessionControl : internalSessionControl;
  const controlBarScopeKey =
    activeSessionControl?.scopeKey ||
    `${subagents?.ownerProfile ?? voiceProfile ?? ""}\0${liveControlSessionId || draftScopeKey || ""}`;

  const commitCommandSelection = (candidate: SlashCommandEntry) => {
    if (!slashToken) return;
    // Fill "/skill " (then the skill sub-picker opens) or "/<cmd> " (then the
    // user can append optional arguments or press Enter to execute).
    const next = replaceLeadingSlashToken(value, slashToken, candidate.token);
    setValue(next.text);
    setDismissedSlashToken("");
    focusTextareaAt(next.cursor);
  };

  const commitTemplateSelection = (fill: string) => {
    setValue(fill);
    setSelectionStart(fill.length);
    setSelectionEnd(fill.length);
    setDismissedSlashToken("");
    focusTextareaAt(fill.length);
  };

  const clearSelectedSkill = () => {
    setSelectedSkill(null);
    window.requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus();
      setSelectionStart(textarea.selectionStart);
      setSelectionEnd(textarea.selectionEnd);
    });
  };

  const send = async (deliveryMode?: ComposerSubmitPayload["deliveryMode"]) => {
    const submittedScopeEpoch = draftScopeEpochRef.current;
    const submittedScopeKey = draftScopeKeyRef.current;
    const isStaleScope = () =>
      draftScopeEpochRef.current !== submittedScopeEpoch ||
      draftScopeKeyRef.current !== submittedScopeKey;
    const hadPendingDrop = Boolean(dropTrackerRef.current?.hasPending());
    if (!canSend && !(hadPendingDrop && canSendBase)) return;
    if (onBeforeSend && onBeforeSend() === false) return;
    if (hadPendingDrop) {
      const ready = await dropTrackerRef.current?.waitForSend();
      if (!ready || isStaleScope()) return;
    }
    const submittedRevision = draftRevision.current;
    const snapshot = resolvePostDropSnapshot({
      hadPendingDrop, submitText, fallbackAttachments: availableAttachments,
      pastedRefText: () => assemblePromptWithPastedTexts(selectedSkill ? buildSkillCommandText(selectedSkill.commandToken, valueRef.current) : valueRef.current.trim(), pasted.ref.current),
      allAttachments: attachmentsRef.current, pendingSubmissions: pendingSubmissions.current,
      isBtwCommand, busyQueueMode, queueing, isAttachmentBusy, canPersistQueuedAttachment,
    });
    if (!snapshot.ok) { if (snapshot.error) setSubmitError(snapshot.error); return; }
    const { text: liveSubmitText, attachments: liveAttachments, steerable: liveSteerable } = snapshot;
    const selection = selectedModelRef.current;
    // Older kernels need a directory lookup for a retired or unreadable default.
    // Ordinary saved routes can send even when the directory is offline.
    const defaultNeedsLookup = !savedDefault?.provider?.trim() || !savedDefault.model.trim() ||
      Boolean(freeSelectionProblem(savedDefault.provider, savedDefault.model, null));
    if (modelPicker?.loadOptions && !modelOptions && !sessionModelStatus && !selection && defaultNeedsLookup) {
      const loaded = await loadModelOptions();
      if (isStaleScope()) return;
      if (draftRevision.current !== submittedRevision || selectedModelRef.current !== selection) {
        setSubmitError("内容或模型有变化，请确认后再发送。");
        return;
      }
      if (!loaded) {
        setSubmitError("无法确认当前模型，请重试或选择其他模型。");
        return;
      }
      const route = savedDefault?.provider && savedDefault.model ? savedDefault : loaded;
      if (!route.provider?.trim() || !route.model?.trim()) {
        setSubmitError("无法确认当前模型，请重试或选择其他模型。");
        return;
      }
      const problem = freeSelectionProblem(route.provider, route.model, loaded);
      if (problem) return; // The resolved route is shown beside the composer.
    }
    const pending = pendingSubmissions.current;
    if (pending.has(submittedRevision) || (pending.size > 0 && !queueing && !isBtwReady)) return;
    const submittedIds = new Set(liveAttachments.map((item) => item.id));
    const submittedPastedIds = new Set(pastedTexts.map((item) => item.id));
    pendingSubmissions.current = new Map(pending).set(submittedRevision, submittedIds);
    setPendingDrafts(pendingSubmissions.current);
    const submittedFromVoice = voiceInputOriginRef.current;
    const payload: ComposerSubmitPayload = {
      text: liveSubmitText, attachments: liveAttachments,
      workspacePath: workspacePath.trim() || undefined,
      modelSelection: selectedModelRef.current ?? undefined,
      reasoningEffort: explicitReasoningEffort,
      skillCommandNames: dispatchableSkillTokens,
      ...(queueing ? { deliveryMode: deliveryMode ?? (liveSteerable ? "steer" : "queue") } : {}),
      ...(submittedFromVoice ? { fromVoice: true } : {}),
    };

    setSubmitError("");
    if (submittedIds.size) markAttachmentsProcessing(submittedIds);
    if (variant !== "big" && transitionSessionId && !queueing && !isBtwReady) {
      recordDetailComposerDeparture({ sessionId: transitionSessionId, boxEl: composerBoxRef.current, textareaEl: textareaRef.current });
    }
    try {
      await onSend?.(payload, { updateAttachment });
      if (isStaleScope()) return;
      // Edits made during handoff belong to the next message, even if the text is identical.
      if (draftRevision.current === submittedRevision) {
        voiceInputOriginRef.current = false;
        const restoredDraft = recall.consumeRestoredDraftAfterSend();
        isRecallingRef.current = false;
        if (restoredDraft) {
          valueRef.current = restoredDraft.text;
          onDraftChange?.(restoredDraft.text);
          setValue(restoredDraft.text);
          focusTextareaAt(restoredDraft.selectionStart, restoredDraft.selectionEnd);
        } else {
          onDraftChange?.("");
          setValue("");
          classicMode.resetHeightAfterSend();
          setSelectionStart(0);
          setSelectionEnd(0);
        }
        setDismissedSlashToken("");
      }
      setSelectedSkill((current) => current === selectedSkill ? null : current);
      pasted.removeIds(submittedPastedIds);
      if (submittedIds.size) {
        attachmentsRef.current = attachmentsRef.current.filter((item) => !submittedIds.has(item.id));
        setAttachments((current) => current.filter((item) => {
          if (!submittedIds.has(item.id)) return true;
          revokeAttachmentPreview(item);
          return false;
        }));
      }
    } catch (error) {
      if (isStaleScope()) return;
      restoreAttachmentState(error, submittedIds);
    } finally {
      if (!isStaleScope()) {
        const remaining = new Map(pendingSubmissions.current);
        remaining.delete(submittedRevision);
        pendingSubmissions.current = remaining;
        setPendingDrafts(remaining);
      }
    }
  };
  const sendRef = useRef(send);
  sendRef.current = send;

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const isComposing = isComposerComposing({
      tracked: imeComposingRef.current,
      native: isImeComposingKeyboardEvent(event),
    });
    if (isComposing) return;

    if (
      selectedSkill &&
      event.key === "Backspace" &&
      selectionStart === 0 &&
      selectionEnd === 0
    ) {
      event.preventDefault();
      clearSelectedSkill();
      return;
    }

    if (mentionPanelOpen) {
      if (event.key === "Escape") {
        event.preventDefault();
        setDismissedMentionToken(mentionTokenKey);
        return;
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setMentionActiveIndex((current) =>
          mentionCandidates.length ? (current + 1) % mentionCandidates.length : 0);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setMentionActiveIndex((current) =>
          mentionCandidates.length
            ? (current - 1 + mentionCandidates.length) % mentionCandidates.length
            : 0);
        return;
      }
      if ((event.key === "Enter" || event.key === "Tab") && mentionCandidates.length > 0) {
        event.preventDefault();
        commitMentionSelection(
          mentionCandidates[Math.min(mentionActiveIndex, mentionCandidates.length - 1)]!,
        );
        return;
      }
    }

    if (skillPanelOpen) {
      if (event.key === "Escape") {
        event.preventDefault();
        setDismissedSlashToken(activeToken?.token ?? "");
        return;
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setSkillActiveIndex((current) =>
          totalCandidates ? (current + 1) % totalCandidates : 0);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setSkillActiveIndex((current) =>
          totalCandidates
            ? (current - 1 + totalCandidates) % totalCandidates
            : 0);
        return;
      }
      if ((event.key === "Enter" || event.key === "Tab") && totalCandidates > 0) {
        event.preventDefault();
        const index = Math.min(skillActiveIndex, totalCandidates - 1);
        if (index < commandCandidates.length) {
          commitCommandSelection(commandCandidates[index]!);
        } else {
          commitSkillSelection(skillCandidates[index - commandCandidates.length]!);
        }
        return;
      }
    }

    const recalled = recall.handleKeyDown({
      key: event.key,
      value,
      selectionStart: textareaRef.current?.selectionStart ?? selectionStart,
      selectionEnd: textareaRef.current?.selectionEnd ?? selectionEnd,
      isComposing,
      popupOpen: mentionPanelOpen || skillPanelOpen,
      shiftKey: event.shiftKey, altKey: event.altKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey,
    });
    if (recalled) {
      event.preventDefault();
      isRecallingRef.current = recalled.active;
      valueRef.current = recalled.text;
      setValue(recalled.text);
      setDismissedSlashToken("");
      setDismissedMentionToken("");
      focusTextareaAt(recalled.selectionStart, recalled.selectionEnd);
      return;
    }

    // 回复进行中：Alt/Option+Enter 排到这次回复之后（Enter 是立即发送）。
    if (queueing && matchesAction("composer.queue", event) && !isComposing) {
      event.preventDefault();
      void send("queue");
      return;
    }

    if (shouldSubmitComposerKey(event, effectiveSubmitShortcut)) {
      event.preventDefault();
      void send();
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!canModifyAttachments) return;
    const textarea = textareaRef.current;
    const pasteStart = textarea?.selectionStart ?? selectionStart;
    const pasteEnd = textarea?.selectionEnd ?? selectionEnd;
    const expectedValue = textarea?.value ?? value;
    const text = event.clipboardData?.getData("text/plain") ?? "";

    const foldLongText = pasted.fold;

    const restoreFallbackText = (rawText: string) => {
      if (mentionPicker && !mentionPicker.disabled && isSingleUrl(rawText)) {
        setUrlDialog({ url: rawText.trim(), start: pasteStart, end: pasteEnd });
        return;
      }
      if (foldLongText(rawText)) return;
      const el = textareaRef.current;
      const current = el?.value ?? expectedValue;
      const start = current === expectedValue ? pasteStart : (el?.selectionStart ?? current.length);
      const end = current === expectedValue ? pasteEnd : (el?.selectionEnd ?? current.length);
      const next = insertTextAtSelection(current, start, end, rawText);
      setValue(next.text);
      setDismissedSlashToken("");
      setDismissedMentionToken("");
      focusTextareaAt(next.cursor);
    };

    const result = handleComposerPaste(event, {
      onFiles: addBrowserFiles,
      onPaths: addPathAttachments,
      onFallbackText: restoreFallbackText,
    });
    if (result.handled) return;

    // A bare-URL paste offers to attach it as an `@url:` reference (only where
    // backend ref expansion is wired, i.e. a mention source is present).
    if (mentionPicker && !mentionPicker.disabled && text && isSingleUrl(text)) {
      event.preventDefault();
      setUrlDialog({ url: text.trim(), start: pasteStart, end: pasteEnd });
      return;
    }

    if (text && foldLongText(text)) {
      event.preventDefault();
    }
  };

  const applyUrlInsertion = (insertText: string) => {
    if (!urlDialog) return;
    const before = value.slice(0, urlDialog.start);
    const after = value.slice(urlDialog.end);
    const insertion = after && !/^\s/.test(after) ? `${insertText} ` : insertText;
    const cursor = before.length + insertion.length;
    setValue(`${before}${insertion}${after}`);
    setUrlDialog(null);
    focusTextareaAt(cursor);
  };

  const hasDroppableData = (event: DragEvent<HTMLDivElement>): boolean =>
    hasAttachableDomDrag(event.dataTransfer, isInternalDrag());

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (!canModifyAttachments || !hasDroppableData(event)) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragActive(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!dragActive) return;
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setDragActive(false);
    }
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!canModifyAttachments || !hasDroppableData(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    dragDepthRef.current = 0;
    setDragActive(false);
    if (!canModifyAttachments || isInternalDrag()) return;

    const types = Array.from(event.dataTransfer.types);
    const paths: string[] = [];
    const text = event.dataTransfer.getData("text/uri-list") || event.dataTransfer.getData("text/plain");
    if (text) paths.push(...text.split(/\r?\n/));
    for (const file of Array.from(event.dataTransfer.files)) {
      const path = (file as File & { path?: string }).path;
      if (path) paths.push(path);
    }

    const resolvedPaths = uniquePaths(paths);
    if (resolvedPaths.length) {
      event.preventDefault();
      addPathAttachments(resolvedPaths);
    } else if (types.includes("Files") && (event.dataTransfer.files.length > 0 || (event.dataTransfer.items?.length ?? 0) > 0)) {
      event.preventDefault();
      const { files, hasDirectory } = splitBrowserDroppedFiles(event.dataTransfer);
      addBrowserFiles(files, hasDirectory ? WEB_DIRECTORY_DROP_ERROR : undefined);
    }
  };

  const closeModelPicker = useCallback(() => {
    modelOpenRef.current = false;
    sendAfterModelSwitch.current = null;
    setModelOpen(false);
  }, []);
  useEffect(() => () => { sendAfterModelSwitch.current = null; }, []);

  const toggleModelPicker = () => {
    if (!modelPicker || modelPickerDisabled) return;
    const next = !modelOpen;
    modelOpenRef.current = next;
    setModelOpen(next);
    if (next) {
      modelOpenSeqRef.current += 1;
      setClosedModelError(null);
      setFailedProvider(undefined);
      setModelError("");
      void refreshOnPickerOpen();
    }
  };

  const reopenModelPickerAfterError = () => {
    if (!modelPicker || modelPickerDisabled) return;
    modelOpenSeqRef.current += 1;
    setClosedModelError(null);
    modelOpenRef.current = true;
    setModelOpen(true);
    void refreshOnPickerOpen();
  };

  const selectModel = async (selection: ComposerModelSelection, asDefault = false) => {
    const select = asDefault ? modelPicker?.onSelectAndSetDefault : modelPicker?.onSelect;
    if (!select || modelPickerDisabled || modelSwitchPending.current) return;
    const switchEpoch = draftScopeEpochRef.current;
    const switchSeq = (modelSwitchSeqRef.current += 1);
    const openSeqAtStart = modelOpenSeqRef.current;
    const wasInstantPicker = classicMode.instantModelPicker;
    const isCurrentSwitch = () =>
      modelSwitchSeqRef.current === switchSeq && draftScopeEpochRef.current === switchEpoch;
    modelSwitchPending.current = true;
    setSwitchingModel(true);
    setFailedProvider(undefined);
    setModelError("");
    setClosedModelError(null);
    try {
      await runWithComposerFocusRestore(async () => {
        const result = await select(selection);
        const returnedError = extractModelSelectError(result);
        if (returnedError) throw new Error(returnedError);
        if (!isCurrentSwitch()) return;
        selectedModelRef.current = selection;
        if (!wasInstantPicker && modelOpenSeqRef.current === openSeqAtStart) {
          modelOpenRef.current = false;
          setModelOpen(false);
        }
        void sendAfterModelSwitch.current?.();
      }, composerBoxRef.current, textareaRef.current);
    } catch (error) {
      if (!isCurrentSwitch()) return;
      if (error instanceof ModelSelectionCancelled) {
        if (!wasInstantPicker && modelOpenSeqRef.current === openSeqAtStart) {
          modelOpenRef.current = false;
          setModelOpen(false);
        }
        return;
      }
      const rawMessage = error instanceof Error ? error.message : String(error ?? ""); // copy-allow: inspected for error classification, never rendered raw
      const normalized = classifyOperationError(error, {
        domain: "connection",
        fallbackTitle: "操作失败，请稍后重试",
      });
      const message =
        normalized.code === "model_resolution_failed" && normalized.hint
          ? `${normalized.title}：${normalized.hint}`
          : normalized.title;
      setFailedProvider(selection.provider);
      const unknownRoute = /unknown provider|provider.{0,50}not (?:found|configured|recognized)|(?:unable|failed) to resolve.{0,30}provider|找不到.{0,16}(?:服务商|供应商)|未知(?:服务商|供应商)/i.test(`${rawMessage}\n${normalized.detail ?? ""}\n${message}`);
      const formatted =
        normalized.code === "model_resolution_failed"
          ? message
          : unknownRoute
            ? "找不到对应的服务商，请到「模型」页检查服务商名称或 provider_key。"
            : message;
      setModelError(formatted);
      if (!modelOpenRef.current) setClosedModelError({ selection, asDefault, message: formatted });
    } finally {
      if (isCurrentSwitch()) {
        modelSwitchPending.current = false;
        sendAfterModelSwitch.current = null;
        setSwitchingModel(false);
      }
    }
  };

  const modelText = modelButtonText(modelPicker, visibleModelOptions);
  const integratedReasoningPicker = useMemo(
    () => (reasoningPicker ? {
      ...reasoningPicker,
      disabled: disabled || reasoningPicker.disabled,
      onSelect: (effort: ReasoningEffort | null) =>
        runWithComposerFocusRestore(
          () => reasoningPicker.onSelect(effort),
          composerBoxRef.current,
          textareaRef.current,
        ),
    } : undefined),
    [disabled, reasoningPicker],
  );
  const voiceButtonTitle = liveVoiceActive
    ? "实时语音通话进行中"
    : !sttEnabled ? "语音识别已关闭"
    : voiceStatus === "recording" ? "停止录音并转写"
    : voiceStatus === "transcribing" ? "正在识别语音…"
    : `语音输入（最多 ${maxRecordingSeconds} 秒）`;
  const voiceButtonDisabled = disabled || voiceStatus === "transcribing" || !sttEnabled || liveVoiceActive;
  const resolvedLoadingPlaceholder =
    loadingPlaceholder ||
    (loadingPlaceholderPrefix
      ? `${loadingPlaceholderPrefix.replace(/[…]+$/u, "")}…`
      : "Hermes 正在回复…");

  return (
    <div className={s.wrapper} data-compact={compact} data-variant={variant} data-update-blocked={voiceStatus !== "idle" ? "true" : undefined}>
      {!isBig ? (
        <ComposerPeerCapsules telemetry={telemetry} subagents={subagents} />
      ) : null}
      {!isBig ? (
        <SessionControlBar
          key={controlBarScopeKey}
          scopeKey={controlBarScopeKey}
          controller={activeSessionControl}
          disabled={disabled}
        />
      ) : null}
      <div
        ref={composerBoxRef}
        className={s.box}
        data-part="composer-box"
        data-disabled={disabled}
        data-drag-active={dragActive}
        data-flush-bottom={flushBottom}
        data-variant={variant}
        onDrop={handleDrop}
        onDragEnter={handleDragEnter}
        onDragLeave={handleDragLeave}
        onDragOver={handleDragOver}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className={s.hiddenFileInput}
          onChange={handleFileInputChange}
          tabIndex={-1}
        />
        {dragActive ? <div className={s.dropOverlay}>松开即可添加为附件</div> : null}

        {isBig ? (
          <div className={s.bigHeader}>
            <span className={s.bigHeaderLabel}>
              <span className={s.bigHeaderDot} aria-hidden="true" />
              {headerLabel}
              {headerExtra}
            </span>
            <span className={s.bigHeaderRight}>
              {displayedTextLength > 0 ? (
                <span className={s.bigHeaderChars}>{displayedTextLength} 字</span>
              ) : null}
              {contextUsage ? (
                <ContextIndicator
                  usage={contextUsage}
                  active={loading}
                  showCompressCommand={showCompressCommand}
                  inspector={contextInspector}
                  side="left"
                />
              ) : null}
            </span>
          </div>
        ) : null}

        <AttachmentTray
          attachments={attachments}
          onRemove={removeAttachment}
          onRetry={retryAttachment}
          pastedTexts={pastedTexts}
          onExpandPastedText={expandPastedText}
          onRemovePastedText={removePastedText}
        />

        {selectedSkill ? (
          <div className={s.selectedSkillRow}>
            <div
              className={s.selectedSkillChip}
              title={`${selectedSkill.displayName} · ${selectedSkill.command}`}
            >
              <AiSkillsIcon aria-hidden="true" />
              <span className={s.selectedSkillKicker}>技能</span>
              <span className={s.selectedSkillName}>{selectedSkill.displayName}</span>
              <span className={s.selectedSkillCommand}>{selectedSkill.command}</span>
              <button
                type="button"
                className={s.selectedSkillRemove}
                onMouseDown={(event) => event.preventDefault()}
                onClick={clearSelectedSkill}
                disabled={controlsDisabled}
                aria-label={`移除技能 ${selectedSkill.displayName}`}
                title="移除技能"
              >
                <CtrlCloseIcon aria-hidden="true" />
              </button>
            </div>
            <span className={s.selectedSkillHint}>接着输入要做的事，按 Backspace 可移除技能</span>
          </div>
        ) : null}

        <VoiceRecordingCapsule
          status={voiceStatus}
          elapsedSeconds={voiceElapsedSeconds}
          waveSamples={voiceWaveSamples}
          cancelArmed={voiceCancelArmed}
          onCancel={cancelVoiceRecording}
          onDone={() => void stopVoiceRecording()}
        />

        <textarea
          ref={textareaRef}
          value={value}
          onChange={(event) => {
            const nextVal = event.target.value;
            setValue(nextVal);
            recall.recordEdit(nextVal);
            setSelectionStart(event.target.selectionStart);
            setSelectionEnd(event.target.selectionEnd);
            setDismissedSlashToken("");
            setDismissedMentionToken("");
          }}
          onKeyDown={handleKeyDown}
          onCompositionStart={handleCompositionStart}
          onCompositionEnd={handleCompositionEnd}
          onKeyUp={syncTextareaSelection}
          onClick={syncTextareaSelection}
          onSelect={syncTextareaSelection}
          onPaste={handlePaste}
          onBlur={classicMode.handleTextareaBlur}
          data-keep-multiline-on-blur={classicMode.keepMultilineOnBlur ? "true" : undefined}
          placeholder={loading ? resolvedLoadingPlaceholder : resolvedPlaceholder}
          rows={1}
          className={s.textarea}
          disabled={disabled}
          aria-label="输入消息"
        />

        <ComposerPopupPanels
          skillPanelOpen={skillPanelOpen}
          isSkillMode={Boolean(skillToken)}
          skillPicker={skillPicker}
          commandCandidates={commandCandidates}
          skillCandidates={skillCandidates}
          skillActiveIndex={skillActiveIndex}
          slashListRef={slashListRef}
          onSkillHover={setSkillActiveIndex}
          onSelectCommand={commitCommandSelection}
          onSelectTemplate={commitTemplateSelection}
          onSelectSkill={commitSkillSelection}
          mentionPanelOpen={mentionPanelOpen}
          mentionLoading={mentionLoading}
          mentionCandidates={mentionCandidates}
          mentionActiveIndex={mentionActiveIndex}
          mentionListRef={mentionListRef}
          onMentionHover={setMentionActiveIndex}
          onSelectMention={commitMentionSelection}
        />

        {!selectedSkill && hints && hints.length > 0 && value.length === 0 ? (
          <div className={s.hintRow}>
            {hints.map((hint, idx) => (
              <span key={`${hint.label}-${idx}`} className={s.hintItem}>
                {hint.kbd ? <span className={s.hintKbd}>{hint.kbd}</span> : null}
                {hint.label}
              </span>
            ))}
          </div>
        ) : null}

        {routeProblem && (
          <div className={s.errorText} role="status">
            {routeProblem}{" "}
            <button type="button" className={s.errorAction} onClick={toggleModelPicker} disabled={modelPickerDisabled}>
              选择其他模型
            </button>
          </div>
        )}
        <ComposerModelSwitchErrorBanner
          failure={modelOpen ? null : closedModelError}
          disabled={modelPickerDisabled || switchingModel}
          onRetry={() => { if (closedModelError) void selectModel(closedModelError.selection, closedModelError.asDefault); }}
          onReopenPicker={reopenModelPickerAfterError}
          onConfigureProvider={modelPicker?.onConfigureProvider}
          onDismiss={() => setClosedModelError(null)}
        />
        <ComposerRecallHint visible={recall.isRecalling} />
        {queueHint && <div className={s.hintRow} role="status">{queueHint}</div>}
        {submitError ? (
          <ComposerErrorMessage
            message={submitError}
            onConfigureVoice={() => navigate("/voice")}
          />
        ) : null}
        {sessionWorkspaceMissing && sessionWorkspacePath ? (
          <div className={s.workspaceMissing} role="alert" data-testid="session-workspace-missing">
            <span>文件夹不存在：{sessionWorkspacePath}。它可能被移走或删掉了，工具会找不到文件。</span>
            {onChangeSessionWorkspace ? (
              <button
                type="button"
                className={s.errorAction}
                onClick={() => void pickSessionWorkspace()}
                disabled={disabled || workspaceChanging}
              >
                重新选择文件夹
              </button>
            ) : null}
          </div>
        ) : null}
        {workspaceError ? (
          <div className={s.workspaceError} role="alert" data-testid="session-workspace-error">
            {workspaceError}
          </div>
        ) : null}

        {contextWarning ? (
          <div className={s.contextWarning} data-risk={contextRisk}>
            <span>{contextWarning}</span>
          </div>
        ) : null}

        <div className={s.toolbar}>
          <div className={s.leftTools}>
            <button
              className={s.iconButton}
              type="button"
              onClick={() => void pickFiles()}
              disabled={!canModifyAttachments}
              title="添加附件"
              aria-label="添加附件"
            >
              <CtrlPlusIcon className={s.toolIcon} aria-hidden="true" />
            </button>
            <button
              className={s.iconButton}
              type="button"
              {...micPointerHandlers}
              disabled={voiceButtonDisabled}
              data-active={voiceStatus !== "idle"}
              data-status={voiceStatus}
              title={voiceButtonTitle}
              aria-label={voiceButtonTitle}
              aria-pressed={voiceStatus === "recording"}
            >
              {voiceStatus === "recording" ? (
                <ChatStopIcon className={s.toolIcon} aria-hidden="true" />
              ) : voiceStatus === "transcribing" ? (
                <LoadingIndicator className={s.toolIcon} size="sm" />
              ) : (
                <AiVoiceIcon className={s.toolIcon} aria-hidden="true" />
              )}
            </button>
            <ComposerLiveVoiceButton liveVoiceCall={liveVoiceCall} disabled={disabled} onBeforeToggle={cancelVoiceRecording} />
            {sessionWorkspacePath !== undefined && onChangeSessionWorkspace ? (
              <button
                className={s.sessionWorkspace}
                type="button"
                data-editable="true"
                data-tour="chat-workspace-bar"
                data-missing={sessionWorkspaceMissing ? "true" : undefined}
                onClick={() => void pickSessionWorkspace()}
                disabled={disabled || workspaceChanging}
                aria-label={workspacePath
                  ? `更改工作目录，当前：${workspacePath}${sessionWorkspaceMissing ? "（文件夹不存在）" : ""}`
                  : "选择这个对话的工作目录"}
                title={workspacePath
                  ? `${workspacePath}${sessionWorkspaceMissing ? " · 文件夹不存在" : ""} · 点击更改工作目录`
                  : "这个对话没有设置工作区，点击选择"}
              >
                {sessionWorkspaceMissing
                  ? <SysWarnIcon className={s.toolIcon} aria-hidden="true" />
                  : <DocFolderIcon className={s.toolIcon} aria-hidden="true" />}
                {workspaceChanging ? <span>正在更改…</span> : workspacePath ? (
                  <>
                    <span className={s.workspaceFullName}>{workspaceName}</span>
                    <span className={s.workspaceCompactName}>{truncateMiddle(workspaceName, 11)}</span>
                  </>
                ) : <span>未设置工作区</span>}
              </button>
            ) : sessionWorkspacePath !== undefined ? (
              <span className={s.sessionWorkspace} data-tour="chat-workspace-bar" title={workspacePath ? `${workspacePath} · 这个对话的工作区` : "这个对话没有设置工作区"}>
                <DocFolderIcon className={s.toolIcon} aria-hidden="true" />
                {workspacePath ? (
                  <>
                    <span className={s.workspaceFullName}>{workspaceName}</span>
                    <span className={s.workspaceCompactName}>{truncateMiddle(workspaceName, 11)}</span>
                  </>
                ) : <span>未设置工作区</span>}
              </span>
            ) : (
              <ComposerWorkspacePill
                workspacePath={workspacePath}
                workspaceName={workspaceName}
                disabled={controlsDisabled}
                onPick={() => void pickWorkspace()}
                onClear={clearWorkspacePath}
              />
            )}
            {modelPicker ? (
              <ComposerModelButton
                className={`${s.toolButton} ${s.modelButton}`}
                iconClassName={s.toolIcon}
                modelNameClassName={s.modelName}
                modelPicker={modelPicker}
                visibleModelOptions={visibleModelOptions}
                modelText={modelText}
                modelOpen={modelOpen}
                disabled={modelPickerDisabled}
                onToggle={toggleModelPicker}
                reasoningPicker={integratedReasoningPicker}
              />
            ) : null}
            {sessionYolo ? <ComposerYoloPill sessionYolo={sessionYolo} /> : null}
            <PendingRoutePills
              pendingRoute={modelPicker?.pendingRoute}
              onCancelPendingRoute={onCancelPendingRoute}
              retryModelSwitch={retryModelSwitch}
              pendingReasoningEffort={pendingReasoningEffort}
              onCancelPendingReasoning={onCancelPendingReasoning}
            />
            {showMeta && (
              <>
                <span className={s.pill}>本地模式</span>
                <span className={s.pill}>完全访问权限</span>
              </>
            )}
          </div>

          <div className={s.rightTools}>
            {!telemetry && loading ? (
              <span className={s.liveDot} aria-hidden="true" />
            ) : null}
            {loading && onStop ? (
              <button
                className={s.sendButton}
                type="button"
                data-mode="stop"
                data-classic-stop={classicMode.alwaysShowStopButton ? "true" : undefined}
                onClick={() => void onStop()}
                disabled={disabled}
                aria-label="停止回复"
                title="停止回复"
              >
                <StopIcon />
                {classicMode.alwaysShowStopButton ? <span>停止</span> : null}
              </button>
            ) : null}
            {(!loading || busySubmitMode || !onStop) && (
              <button
                className={s.sendButton}
                type="button"
                data-ready={canSend}
                onClick={() => void send()}
                disabled={!canSend}
                aria-label={submitLabel}
                title={queueHint || (queueing
                  ? `${submitLabel}（${steerable ? `Enter 立即发送，${getShortcutHint("composer.queue")} 排队` : "回复结束后自动发送"}）`
                  : `${submitLabel}（${submitHint}）`)}
              >
                <SendIcon />
                <span>{isBtwReady ? "侧边提问" : switchingSessionModel ? "切换中…" : confirmingModel ? "确认中…" : steerable ? "立即发送" : queueing ? "排队" : "发送"}</span>
              </button>
            )}
          </div>
        </div>
      </div>
      {modelOpen ? (
        <ModelPickerModal
          modelSearch={modelSearch}
          onSearchChange={setModelSearch}
          onClose={closeModelPicker}
          returnFocusRef={textareaRef}
          onKeyDownCapture={(event) => {
            if (!modelSwitchPending.current || isImeComposingKeyboardEvent(event)) return;
            if (!shouldSubmitComposerKey(event, effectiveSubmitShortcut)) return;
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) sendAfterModelSwitch.current = send;
          }}
          loading={modelLoading}
          refreshing={modelRefreshing}
          onRefreshModels={modelPicker?.loadOptions ? (opts) => void fetchModelOptions(true, { silent: opts?.silent, bypassCache: true }) : undefined}
          error={modelError}
          failedProvider={failedProvider}
          modelOptions={visibleModelOptions}
          sessionModelStatus={sessionModelStatus}
          onRetrySessionModel={modelPicker?.onRetrySessionModel}
          selected={modelPicker?.selected}
          pendingRoute={modelPicker?.pendingRoute}
          sessionBusy={modelPicker?.sessionBusy ?? loading}
          switchingModel={switchingModel}
          onSelectModel={(selection) => void selectModel(selection)}
          onSelectAndSetDefault={modelPicker?.onSelectAndSetDefault
            ? selection => void selectModel(selection, true)
            : undefined}
          onConfigureProvider={(providerId) => {
            setModelOpen(false);
            modelPicker?.onConfigureProvider?.(providerId);
          }}
          reasoningPicker={integratedReasoningPicker}
        />
      ) : null}
      {workspacePickerOpen ? (
        <WorkspacePickerModal
          open
          initialPath={workspacePath}
          onCancel={() => setWorkspacePickerOpen(false)}
          onConfirm={(path) => {
            setWorkspacePickerOpen(false);
            applyWorkspacePath(path);
          }}
        />
      ) : null}
      <UrlDialog
        open={Boolean(urlDialog)}
        url={urlDialog?.url ?? ""}
        onInsertReference={() => applyUrlInsertion(urlReferenceText(urlDialog?.url ?? ""))}
        onInsertPlain={() => applyUrlInsertion(urlDialog?.url ?? "")}
        onAttachImage={(imageUrl) => attachImageFromUrl(imageUrl)}
        onCancel={() => setUrlDialog(null)}
      />
    </div>
  );
}
