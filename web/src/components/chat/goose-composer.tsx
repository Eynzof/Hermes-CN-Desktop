import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useAtomValue } from "jotai";
import { useNavigate } from "react-router-dom";
import {
  AiGitBranchIcon,
  AiSkillsIcon,
  AiVoiceIcon,
  ChatMentionIcon,
  ChatStopIcon,
  CtrlCloseIcon,
  CtrlPlusIcon,
  DocFolderIcon,
  DocHtmlIcon,
  DocMarkdownIcon,
  ImChatBubbleIcon,
  NavAgentIcon,
  SysWarnIcon,
} from "@hermes/icons";
import { LoadingIndicator, LoadingState } from "@hermes/shared-ui";
import type { ModelOptionsResult } from "@hermes/protocol";
import { fileNameFromPath } from "@/lib/composer-prompt";
import { formatElapsedTimer } from "@/lib/format";
import { useLiveLoadingPlaceholder } from "@/hooks/use-composer-timer";
import { subscribeModelOptionsInvalidation } from "@/lib/model-options-cache";
import { truncateMiddle } from "@/lib/truncate-middle";
import {
  buildSkillCommandText,
  extractBodyAfterLeadingSlashToken,
  filterComposerSkills,
  getLeadingSlashToken,
  getSkillNamespaceToken,
  replaceLeadingSlashToken,
  parseLeadingSlashCommand,
  type ComposerSkillCandidate,
} from "@/lib/composer-skills";
import {
  filterComposerCommands,
  isBuiltinComposerCommandToken,
  parseBuiltinComposerCommand,
} from "@/lib/builtin-commands";
import {
  filterSlashCatalog,
  type SlashCommandEntry,
} from "@/lib/slash-catalog";
import {
  buildMentionReplacement,
  getActiveMentionToken,
  getMentionCandidates,
  type MentionCandidate,
  type MentionKind,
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
import { useMicRecorder } from "@/hooks/use-mic-recorder";
import { MicrophonePermissionRecovery } from "@/components/microphone-permission-recovery";
import { SAVED_MICROPHONE_BLOCK } from "@/lib/microphone-permission";
import {
  isVoiceSetupErrorMessage,
  sttEnabledFromConfig,
  transcribeAudioBlob,
  voiceErrorMessage,
  voiceMaxRecordingSecondsFromConfig,
} from "@/lib/voice";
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
  type ComposerMentionPickerProps,
  type ComposerModelPickerProps,
  type ComposerModelSelection,
  type ComposerReasoningPickerProps,
  type ComposerSkillPickerProps,
  type ComposerSlashCatalogProps,
  type ComposerSubmitControls,
  type ComposerSubmitPayload,
  type ComposerTelemetryProps,
} from "./composer-types";
import {
  ComposerTelemetryEar,
  ComposerTelemetryRibbon,
  useTelemetryRibbonState,
} from "./composer-telemetry-ribbon";
import {
  AttachmentTray,
  attachmentIdentity,
  createFileAttachment,
  createPathAttachment,
  isAttachmentBusy,
  MAX_ATTACHMENT_BYTES,
  revokeAttachmentPreview,
  uniquePaths,
} from "./goose-composer-attachments";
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
import { ComposerModelButton } from "./goose-composer-reasoning";
import { ComposerWorkspacePill } from "./composer-workspace-pill";
import { useComposerSendLanding } from "./send-transition";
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
  /** Live 1Hz placeholder prefix updated directly via DOM ref (0 React re-renders). */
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
  /** Session id for consuming a pending home->detail composer FLIP snapshot on mount. */
  transitionSessionId?: string;
}

function messageFromError(error: unknown): string {
  return error instanceof Error ? error.message : String(error || "发送失败");
}

function MentionIcon({ kind }: { kind: MentionKind }) {
  switch (kind) {
    case "folder":
      return <DocFolderIcon aria-hidden="true" />;
    case "url":
      return <DocHtmlIcon aria-hidden="true" />;
    case "git":
      return <AiGitBranchIcon aria-hidden="true" />;
    case "session":
      return <ImChatBubbleIcon aria-hidden="true" />;
    case "file":
      return <DocMarkdownIcon aria-hidden="true" />;
    case "agent":
      return <NavAgentIcon aria-hidden="true" />;
    default:
      return <ChatMentionIcon aria-hidden="true" />;
  }
}

function formatVoiceElapsed(seconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(safeSeconds / 60);
  const remainingSeconds = safeSeconds % 60;
  return `${minutes}:${remainingSeconds.toString().padStart(2, "0")}`;
}

export function ComposerErrorMessage({
  message,
  onConfigureVoice,
}: {
  message: string;
  onConfigureVoice?: () => void;
}) {
  if (message === SAVED_MICROPHONE_BLOCK) {
    return <div className={s.errorText}><MicrophonePermissionRecovery recordingError className={s.errorAction} /></div>;
  }
  const showVoiceSetup = isVoiceSetupErrorMessage(message);
  return (
    <div className={s.errorText}>
      <span>{message}</span>
      {showVoiceSetup && onConfigureVoice ? (
        <button type="button" className={s.errorAction} onClick={onConfigureVoice}>
          去配置语音
        </button>
      ) : null}
    </div>
  );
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
  loadingTurnStartedAt,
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
  onDraftChange,
  showCompressCommand = true,
  initialWorkspacePath = "",
  sessionWorkspacePath,
  onChangeSessionWorkspace,
  sessionWorkspaceMissing = false,
  voiceConfig = null,
  transitionSessionId,
}: GooseComposerProps) {
  const composerBoxRef = useRef<HTMLDivElement>(null);
  useComposerSendLanding(composerBoxRef, transitionSessionId);
  const navigate = useNavigate();
  const configuredSubmitShortcut = useAtomValue(composerSubmitShortcutAtom);
  const effectiveSubmitShortcut = submitShortcut ?? configuredSubmitShortcut;
  const submitHint = composerSubmitShortcutHint(effectiveSubmitShortcut);
  const altLabel = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform) ? "⌥" : "Alt";
  const isBig = variant === "big";
  const [value, setDraftValue] = useState(initial);
  const draftRevision = useRef(0);
  const setValue = useCallback((text: string) => {
    draftRevision.current += 1;
    setDraftValue(text);
  }, []);
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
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
  const [modelOptions, setModelOptions] = useState<ModelOptionsResult | null>(
    modelPicker?.initialOptions ?? null,
  );
  const [modelLoading, setModelLoading] = useState(false);
  const [modelError, setModelError] = useState("");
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
  const [voiceStatus, setVoiceStatus] = useState<"idle" | "recording" | "transcribing">("idle");
  const [voiceElapsedSeconds, setVoiceElapsedSeconds] = useState(0);
  const { handle: micRecorder, level: voiceLevel } = useMicRecorder();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const slashListRef = useRef<HTMLDivElement>(null);
  const mentionListRef = useRef<HTMLDivElement>(null);
  const imeComposingRef = useRef(false);
  const imeEndTimerRef = useRef<number | undefined>(undefined);
  const valueRef = useRef(initial);
  const voiceStatusRef = useRef(voiceStatus);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const attachmentsRef = useRef<ComposerAttachment[]>([]);
  const modelLoadPromiseRef = useRef<Promise<ModelOptionsResult> | null>(null);
  const selectedModelRef = useRef<ComposerModelSelection | null>(modelPicker?.selected ?? null);
  const dragDepthRef = useRef(0);
  const voiceStartedAtRef = useRef(0);
  const voiceIntervalRef = useRef<number | null>(null);
  const voiceTimeoutRef = useRef<number | null>(null);
  const pendingSubmissions = useRef(new Map<number, ReadonlySet<string>>());
  const [pendingDrafts, setPendingDrafts] = useState(pendingSubmissions.current);
  const availableAttachments = pendingDrafts.size
    ? attachments.filter((item) => !Array.from(pendingDrafts.values()).some((ids) => ids.has(item.id)))
    : attachments;
  const hasProcessingAttachment = availableAttachments.some(isAttachmentBusy);
  const sttEnabled = sttEnabledFromConfig(voiceConfig);
  const maxRecordingSeconds = voiceMaxRecordingSecondsFromConfig(voiceConfig);
  const contextRisk = contextUsageRisk(contextUsage);
  const contextWarning = contextRiskText(contextRisk, loading);
  const controlsDisabled = disabled || loading;
  const modelPickerDisabled = controlsDisabled || Boolean(modelPicker?.disabled);
  const submitText = selectedSkill
    ? buildSkillCommandText(selectedSkill.skill.name, value)
    : value.trim();
  const displayedTextLength = value.length;
  const busyQueueMode = loading && busySubmitMode === "queue";
  const queueing = busyQueueMode && !parseBuiltinComposerCommand(submitText);
  const slashName = queueing ? parseLeadingSlashCommand(submitText)?.name : undefined;
  // 回复进行中，纯文字消息默认「立即发送」（steer）；带附件或斜杠指令只能排队。
  const steerable = queueing && !availableAttachments.length && Boolean(submitText) && !submitText.startsWith("/");
  let queueHint = "";
  if (pendingDrafts.has(draftRevision.current) || (pendingDrafts.size > 0 && !queueing)) {
    queueHint = "上一条还在发送，请稍等。";
  } else if (busyQueueMode && !queueing && availableAttachments.length) {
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
  const submitLabel = confirmingModel ? "正在确认这个对话的模型…"
    : steerable ? "立即发送" : queueing ? "排队发送" : "发送消息";
  const savedDefault = modelPicker?.defaultSelection;
  const knownRoute = modelPicker?.selected
    ?? (modelOptions && savedDefault?.provider && savedDefault.model ? savedDefault : visibleModelOptions);
  const routeProblem = freeSelectionProblem(
    knownRoute?.provider,
    knownRoute?.model,
    modelOptions,
  );
  const canSend =
    (submitText.length > 0 || availableAttachments.length > 0) &&
    !disabled && (!loading || Boolean(busySubmitMode)) && !queueHint &&
    !hasProcessingAttachment && !routeProblem;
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
  const skillCandidates = useMemo(
    () => skillToken && skillPicker
      ? filterComposerSkills(skillPicker.skills, skillToken.query)
      : [],
    [skillPicker, skillToken],
  );
  // Command mode only: rank top-level commands (from Core's commands.catalog when
  // wired, else built-in fallback). A fully-typed "/compress" sets builtinSlash,
  // the panel closes, and Enter runs the command immediately.
  const commandCandidates = useMemo<SlashCommandEntry[]>(() => {
    if (skillToken || !slashToken || builtinSlash) return [];
    if (slashCatalog) {
      return filterSlashCatalog(slashCatalog.commands, slashToken.query);
    }
    return filterComposerCommands(slashToken.query, {
      skillsAvailable,
      includeCompress: showCompressCommand,
    }).map((item) => ({
      ...item,
      category: item.kind === "namespace" ? "命令组" : "内置命令",
      aliases: [item.token],
    }));
  }, [builtinSlash, showCompressCommand, skillsAvailable, skillToken, slashCatalog, slashToken]);
  const totalCandidates = commandCandidates.length + skillCandidates.length;
  const skillPanelOpen = Boolean(
    activeToken &&
    !builtinSlash &&
    !controlsDisabled &&
    dismissedSlashToken !== activeToken.token &&
    (commandCandidates.length > 0 || (skillToken && skillsAvailable)),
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

  const clearVoiceTimers = useCallback(() => {
    if (voiceIntervalRef.current !== null) {
      window.clearInterval(voiceIntervalRef.current);
      voiceIntervalRef.current = null;
    }
    if (voiceTimeoutRef.current !== null) {
      window.clearTimeout(voiceTimeoutRef.current);
      voiceTimeoutRef.current = null;
    }
  }, []);

  const focusTextareaAt = useCallback((cursor: number) => {
    window.requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus();
      textarea.setSelectionRange(cursor, cursor);
      setSelectionStart(cursor);
      setSelectionEnd(cursor);
    });
  }, []);

  const insertTranscript = useCallback((transcript: string) => {
    const text = transcript.trim();
    if (!text) return;

    const current = valueRef.current;
    const textarea = textareaRef.current;
    const rawStart = textarea?.selectionStart ?? selectionStart;
    const rawEnd = textarea?.selectionEnd ?? selectionEnd;
    const start = Math.max(0, Math.min(rawStart, current.length));
    const end = Math.max(start, Math.min(rawEnd, current.length));
    const before = current.slice(0, start);
    const after = current.slice(end);
    const prefix = before && !/\s$/.test(before) ? " " : "";
    const suffix = after && !/^\s/.test(after) ? " " : "";
    const next = `${before}${prefix}${text}${suffix}${after}`;
    const cursor = before.length + prefix.length + text.length;

    valueRef.current = next;
    setValue(next);
    setDismissedSlashToken("");
    focusTextareaAt(cursor);
  }, [focusTextareaAt, selectionEnd, selectionStart]);

  const stopVoiceRecording = useCallback(async () => {
    if (voiceStatusRef.current !== "recording") return;
    clearVoiceTimers();
    voiceStatusRef.current = "transcribing";
    setVoiceStatus("transcribing");
    try {
      const result = await micRecorder.stop();
      if (!result) {
        voiceStatusRef.current = "idle";
        setVoiceStatus("idle");
        return;
      }
      const response = await transcribeAudioBlob(result.audio);
      const transcript = response.transcript.trim();
      if (!transcript) {
        setSubmitError("没听清，请再说一次。");
      } else {
        setSubmitError("");
        insertTranscript(transcript);
      }
    } catch (error) {
      setSubmitError(voiceErrorMessage(error, "语音转写失败"));
    } finally {
      voiceStatusRef.current = "idle";
      setVoiceStatus("idle");
      setVoiceElapsedSeconds(0);
    }
  }, [clearVoiceTimers, insertTranscript, micRecorder]);

  const startVoiceRecording = useCallback(async () => {
    if (controlsDisabled || voiceStatus !== "idle") return;
    if (!sttEnabled) {
      setSubmitError("语音识别已关闭，请先在“语音”页开启。");
      return;
    }

    setSubmitError("");
    try {
      await micRecorder.start({
        onError: (error) => setSubmitError(voiceErrorMessage(error, "录音失败")),
      });
      voiceStartedAtRef.current = Date.now();
      setVoiceElapsedSeconds(0);
      voiceStatusRef.current = "recording";
      setVoiceStatus("recording");
      voiceIntervalRef.current = window.setInterval(() => {
        setVoiceElapsedSeconds((Date.now() - voiceStartedAtRef.current) / 1000);
      }, 250);
      voiceTimeoutRef.current = window.setTimeout(() => {
        void stopVoiceRecording();
      }, maxRecordingSeconds * 1000);
    } catch (error) {
      clearVoiceTimers();
      voiceStatusRef.current = "idle";
      setVoiceStatus("idle");
      setSubmitError(voiceErrorMessage(error, "录音失败"));
    }
  }, [clearVoiceTimers, controlsDisabled, maxRecordingSeconds, micRecorder, stopVoiceRecording, sttEnabled, voiceStatus]);

  const toggleVoiceRecording = useCallback(() => {
    if (voiceStatus === "recording") {
      void stopVoiceRecording();
      return;
    }
    if (voiceStatus === "idle") {
      void startVoiceRecording();
    }
  }, [startVoiceRecording, stopVoiceRecording, voiceStatus]);

  // Make `initial` reactive so external prefill (e.g. quick-start recipes) takes
  // effect after mount. We focus the textarea on non-empty external pushes so
  // the user can keep typing without an extra click.
  useEffect(() => {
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

  useEffect(() => {
    if (autoFocus) {
      textareaRef.current?.focus();
    }
  }, [autoFocus]);

  useEffect(() => {
    const nextPath = normalizeWorkspacePath(initialWorkspacePath);
    if (!nextPath) return;
    setWorkspacePath(nextPath);
    writeWorkspacePath(nextPath);
    rememberWorkspaceProject(nextPath);
  }, [initialWorkspacePath]);

  useEffect(() => {
    valueRef.current = value;
    onDraftChange?.(value);
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 196)}px`;
  }, [onDraftChange, value]);

  useEffect(() => {
    voiceStatusRef.current = voiceStatus;
  }, [voiceStatus]);

  useEffect(() => () => clearVoiceTimers(), [clearVoiceTimers]);
  useEffect(() => () => window.clearTimeout(imeEndTimerRef.current), []);

  useEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);

  useEffect(() => {
    selectedModelRef.current = modelPicker?.selected ?? null;
  }, [modelPicker?.selected]);

  useEffect(() => {
    return () => {
      attachmentsRef.current.forEach(revokeAttachmentPreview);
    };
  }, []);

  useEffect(() => {
    if (!controlsDisabled) return;
    setWorkspacePickerOpen(false);
    setModelOpen(false);
    setDismissedSlashToken("");
    setDismissedMentionToken("");
    setDragActive(false);
    dragDepthRef.current = 0;
  }, [controlsDisabled]);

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
    setAttachments((current) => {
      const existing = new Set(current.map(attachmentIdentity));
      const additions: ComposerAttachment[] = [];
      for (const draft of drafts) {
        const identity = attachmentIdentity(draft);
        if (existing.has(identity)) {
          revokeAttachmentPreview(draft);
          continue;
        }
        existing.add(identity);
        additions.push(draft);
      }
      return additions.length ? [...current, ...additions] : current;
    });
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
    appendAttachmentDrafts(nextPaths.map((path, index) => createPathAttachment(path, index)));
  }, [appendAttachmentDrafts]);

  const addBrowserFiles = useCallback((files: File[] | FileList) => {
    const accepted: File[] = [];
    const rejected: string[] = [];
    for (const file of Array.from(files)) {
      if (file.size === 0) {
        rejected.push(`${file.name || "未命名文件"} 是空文件`);
        continue;
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        rejected.push(`${file.name || "未命名文件"} 超过 50 MB`);
        continue;
      }
      accepted.push(file);
    }

    if (rejected.length) {
      setSubmitError(rejected.slice(0, 2).join("；"));
    } else {
      setSubmitError("");
    }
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

      if (controlsDisabled) {
        dragDepthRef.current = 0;
        setDragActive(false);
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
  }, [addPathAttachments, controlsDisabled]);

  const pickFiles = async () => {
    if (controlsDisabled) return;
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

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    if (!controlsDisabled && event.target.files) {
      addBrowserFiles(event.target.files);
    }
    event.target.value = "";
  };

  const attachImageFromUrl = async (imageUrl: string) => {
    if (controlsDisabled) return;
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
    setAttachments((current) => {
      const target = current.find((item) => item.id === id);
      if (target) revokeAttachmentPreview(target);
      return current.filter((item) => item.id !== id);
    });
  };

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
    const message = messageFromError(error);
    const failedId = error instanceof ComposerAttachmentError ? error.attachmentId : undefined;
    setAttachments((current) => current.map((item) => {
      if (!submittedIds.has(item.id)) return item;
      return item.id === failedId
        ? { ...item, status: "error", error: message }
        : { ...item, status: "ready", error: undefined, progress: undefined };
    }));
    setSubmitError(message);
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
    setSelectionStart(next.cursor);
    setSelectionEnd(next.cursor);
    setDismissedSlashToken("");
    window.requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus();
      textarea.setSelectionRange(next.cursor, next.cursor);
      setSelectionStart(next.cursor);
      setSelectionEnd(next.cursor);
    });
  };

  const commitMentionSelection = (candidate: MentionCandidate) => {
    if (!mentionToken) return;
    const next = buildMentionReplacement(value, mentionToken, candidate);
    setValue(next.text);
    setSelectionStart(next.cursor);
    setSelectionEnd(next.cursor);
    setDismissedMentionToken("");
    window.requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus();
      textarea.setSelectionRange(next.cursor, next.cursor);
      setSelectionStart(next.cursor);
      setSelectionEnd(next.cursor);
    });
  };

  const commitCommandSelection = (candidate: SlashCommandEntry) => {
    if (!slashToken) return;
    // Fill "/skill " (then the skill sub-picker opens) or "/<cmd> " (then the
    // user can append optional arguments or press Enter to execute).
    const next = replaceLeadingSlashToken(value, slashToken, candidate.token);
    setValue(next.text);
    setSelectionStart(next.cursor);
    setSelectionEnd(next.cursor);
    setDismissedSlashToken("");
    window.requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus();
      textarea.setSelectionRange(next.cursor, next.cursor);
      setSelectionStart(next.cursor);
      setSelectionEnd(next.cursor);
    });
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
    const submittedRevision = draftRevision.current;
    if (!canSend) return;
    if (onBeforeSend && onBeforeSend() === false) return;
    const selection = selectedModelRef.current;
    // Older kernels need a directory lookup for a retired or unreadable default.
    // Ordinary saved routes can send even when the directory is offline.
    const defaultNeedsLookup = !savedDefault?.provider?.trim() || !savedDefault.model.trim() ||
      Boolean(freeSelectionProblem(savedDefault.provider, savedDefault.model, null));
    if (modelPicker?.loadOptions && !modelOptions && !sessionModelStatus && !selection && defaultNeedsLookup) {
      const loaded = await loadModelOptions();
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
    if (pending.has(submittedRevision) || (pending.size > 0 && !queueing)) return;
    const submittedIds = new Set(availableAttachments.map((item) => item.id));
    pendingSubmissions.current = new Map(pending).set(submittedRevision, submittedIds);
    setPendingDrafts(pendingSubmissions.current);
    const payload: ComposerSubmitPayload = {
      text: submitText,
      attachments: availableAttachments,
      workspacePath: workspacePath.trim() || undefined,
      modelSelection: selectedModelRef.current ?? undefined,
      reasoningEffort: reasoningPicker?.value ?? undefined,
      skillCommandNames: skillPicker?.skills.map((skill) => skill.name),
      ...(queueing ? { deliveryMode: deliveryMode ?? (steerable ? "steer" : "queue") } : {}),
    };

    setSubmitError("");
    if (submittedIds.size) markAttachmentsProcessing(submittedIds);
    try {
      await onSend?.(payload, { updateAttachment });
      // Edits made during handoff belong to the next message, even if the text is identical.
      if (draftRevision.current === submittedRevision) {
        onDraftChange?.("");
        setValue("");
        setSelectionStart(0);
        setSelectionEnd(0);
        setDismissedSlashToken("");
      }
      setSelectedSkill((current) => current === selectedSkill ? null : current);
      if (submittedIds.size) {
        setAttachments((current) => current.filter((item) => {
          if (!submittedIds.has(item.id)) return true;
          revokeAttachmentPreview(item);
          return false;
        }));
      }
    } catch (error) {
      restoreAttachmentState(error, submittedIds);
    } finally {
      const remaining = new Map(pendingSubmissions.current);
      remaining.delete(submittedRevision);
      pendingSubmissions.current = remaining;
      setPendingDrafts(remaining);
    }
  };

  const handleCompositionStart = () => {
    window.clearTimeout(imeEndTimerRef.current);
    imeComposingRef.current = true;
  };

  // WebKit 先发 compositionend，再发确认候选词的那次回车，所以等这一轮事件处理完才算结束。
  const handleCompositionEnd = () => {
    window.clearTimeout(imeEndTimerRef.current);
    imeEndTimerRef.current = window.setTimeout(() => {
      imeComposingRef.current = false;
    }, 0);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const isComposing = isComposerComposing({
      tracked: imeComposingRef.current,
      native: event.nativeEvent.isComposing,
    });
    // WebKit can report IME confirmation after compositionend with isComposing already false.
    if (isComposing || event.nativeEvent.keyCode === 229 || event.key === "Process") return;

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

    // 回复进行中：Alt/Option+Enter 排到这次回复之后（Enter 是立即发送）。
    if (queueing && event.key === "Enter" && event.altKey && !event.shiftKey && !isComposing) {
      event.preventDefault();
      void send("queue");
      return;
    }

    const shouldSubmit = shouldSubmitComposerKey({
      key: event.key,
      shiftKey: event.shiftKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
      isComposing,
    }, effectiveSubmitShortcut);

    if (shouldSubmit) {
      event.preventDefault();
      void send();
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (controlsDisabled) return;
    const textarea = textareaRef.current;
    const pasteStart = textarea?.selectionStart ?? selectionStart;
    const pasteEnd = textarea?.selectionEnd ?? selectionEnd;
    const expectedValue = textarea?.value ?? value;
    const text = event.clipboardData?.getData("text/plain") ?? "";

    const restoreFallbackText = (rawText: string) => {
      if (mentionPicker && !mentionPicker.disabled && isSingleUrl(rawText)) {
        setUrlDialog({ url: rawText.trim(), start: pasteStart, end: pasteEnd });
        return;
      }
      const el = textareaRef.current;
      const current = el?.value ?? expectedValue;
      const start = current === expectedValue ? pasteStart : (el?.selectionStart ?? current.length);
      const end = current === expectedValue ? pasteEnd : (el?.selectionEnd ?? current.length);
      const next = insertTextAtSelection(current, start, end, rawText);
      setValue(next.text);
      setSelectionStart(next.cursor);
      setSelectionEnd(next.cursor);
      setDismissedSlashToken("");
      setDismissedMentionToken("");
      window.requestAnimationFrame(() => {
        const target = textareaRef.current;
        if (!target) return;
        target.focus();
        target.setSelectionRange(next.cursor, next.cursor);
        setSelectionStart(next.cursor);
        setSelectionEnd(next.cursor);
      });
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
    }
  };

  const applyUrlInsertion = (insertText: string) => {
    if (!urlDialog) return;
    const before = value.slice(0, urlDialog.start);
    const after = value.slice(urlDialog.end);
    const insertion = after && !/^\s/.test(after) ? `${insertText} ` : insertText;
    const cursor = before.length + insertion.length;
    setValue(`${before}${insertion}${after}`);
    setSelectionStart(cursor);
    setSelectionEnd(cursor);
    setUrlDialog(null);
    window.requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus();
      textarea.setSelectionRange(cursor, cursor);
      setSelectionStart(cursor);
      setSelectionEnd(cursor);
    });
  };

  const hasDroppableData = (event: DragEvent<HTMLDivElement>): boolean => {
    const types = Array.from(event.dataTransfer.types);
    return types.includes("Files") || types.includes("text/plain") || types.includes("text/uri-list");
  };

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (controlsDisabled || !hasDroppableData(event)) return;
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
    if (controlsDisabled || !hasDroppableData(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current = 0;
    setDragActive(false);
    if (controlsDisabled) return;

    const paths: string[] = [];
    const text = event.dataTransfer.getData("text/uri-list") || event.dataTransfer.getData("text/plain");
    if (text) paths.push(...text.split(/\r?\n/));
    for (const file of Array.from(event.dataTransfer.files)) {
      const path = (file as File & { path?: string }).path;
      if (path) paths.push(path);
    }

    if (paths.length) {
      addPathAttachments(paths);
    } else {
      addBrowserFiles(event.dataTransfer.files);
    }
  };

  const fetchModelOptions = useCallback(async (force = false) => {
    const loader = modelPicker?.loadOptions;
    if (!loader) return modelOptions;
    if (!force && modelOptions) return modelOptions;
    if (!force && modelLoadPromiseRef.current) return modelLoadPromiseRef.current.catch(() => null);

    setModelLoading(true);
    setModelError("");
    const promise = loader()
      .then((options) => {
        if (modelLoadPromiseRef.current === promise) setModelOptions(options);
        return options;
      })
      .catch((error) => {
        if (modelLoadPromiseRef.current === promise) setModelError(messageFromError(error));
        throw error;
      })
      .finally(() => {
        if (modelLoadPromiseRef.current !== promise) return;
        modelLoadPromiseRef.current = null;
        setModelLoading(false);
      });
    modelLoadPromiseRef.current = promise;
    try {
      return await promise;
    } catch {
      return null;
    }
  }, [modelOptions, modelPicker?.loadOptions]);

  const loadModelOptions = useCallback(() => fetchModelOptions(false), [fetchModelOptions]);
  const modelOpenRef = useRef(modelOpen);
  modelOpenRef.current = modelOpen;
  const fetchModelOptionsRef = useRef(fetchModelOptions);
  fetchModelOptionsRef.current = fetchModelOptions;

  useEffect(() => {
    return subscribeModelOptionsInvalidation(() => {
      modelLoadPromiseRef.current = null;
      setModelOptions(null);
      setModelLoading(false);
      if (modelOpenRef.current) void fetchModelOptionsRef.current(true);
    });
  }, []);

  const modelSwitchPending = useRef(false);
  const sendAfterModelSwitch = useRef<(() => Promise<void>) | null>(null);
  const closeModelPicker = useCallback(() => {
    sendAfterModelSwitch.current = null;
    setModelOpen(false);
  }, []);
  useEffect(() => () => { sendAfterModelSwitch.current = null; }, []);

  const toggleModelPicker = () => {
    if (!modelPicker || modelPickerDisabled) return;
    const next = !modelOpen;
    setModelOpen(next);
    if (next) {
      if (failedProvider) {
        setFailedProvider(undefined);
        setModelError("");
      }
      void loadModelOptions();
    }
  };

  const selectModel = async (selection: ComposerModelSelection, asDefault = false) => {
    const select = asDefault ? modelPicker?.onSelectAndSetDefault : modelPicker?.onSelect;
    if (!select || modelPickerDisabled || modelSwitchPending.current) return;
    modelSwitchPending.current = true;
    setSwitchingModel(true);
    setFailedProvider(undefined);
    setModelError("");
    try {
      await select(selection);
      selectedModelRef.current = selection;
      setModelOpen(false);
      void sendAfterModelSwitch.current?.();
    } catch (error) {
      // Declining the model warning closes the picker with nothing changed.
      if (error instanceof ModelSelectionCancelled) {
        setModelOpen(false);
        return;
      }
      const message = messageFromError(error);
      setFailedProvider(selection.provider);
      const unknownRoute = /unknown provider|provider.{0,50}not (?:found|configured|recognized)|(?:unable|failed) to resolve.{0,30}provider|找不到.{0,16}(?:服务商|供应商)|未知(?:服务商|供应商)/i.test(message);
      setModelError(unknownRoute ? `找不到对应的服务商，请到“模型”页检查服务商名称或 provider_key。内核提示：${message}` : message);
    } finally {
      modelSwitchPending.current = false;
      sendAfterModelSwitch.current = null;
      setSwitchingModel(false);
    }
  };

  useEffect(() => {
    if (!modelPicker?.loadOptions || modelPickerDisabled) return;
    if (modelOptions || modelLoadPromiseRef.current) return;

    let cancelled = false;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    let idleId: number | undefined;
    const run = () => {
      if (!cancelled) void loadModelOptions();
    };

    if ("requestIdleCallback" in window) {
      idleId = window.requestIdleCallback(run, { timeout: 1200 });
    } else {
      timeoutId = setTimeout(run, 250);
    }

    return () => {
      cancelled = true;
      if (idleId !== undefined) window.cancelIdleCallback(idleId);
      if (timeoutId !== undefined) clearTimeout(timeoutId);
    };
  }, [loadModelOptions, modelOptions, modelPicker?.loadOptions, modelPickerDisabled]);

  const queryOptions = modelPicker?.initialOptions ?? null;
  const prevQueryOptionsRef = useRef(queryOptions);
  useLayoutEffect(() => {
    const prev = prevQueryOptionsRef.current;
    prevQueryOptionsRef.current = queryOptions;
    if (queryOptions === prev) return;
    if (queryOptions !== null) {
      // A refreshed catalog supersedes any load started against the previous config.
      modelLoadPromiseRef.current = null;
      setModelLoading(false);
      setModelOptions(queryOptions);
    } else if (!modelLoadPromiseRef.current) {
      setModelOptions(null);
    }
  }, [queryOptions]);

  const modelText = modelButtonText(modelPicker, visibleModelOptions);
  const integratedReasoningPicker = useMemo(
    () => (reasoningPicker ? { ...reasoningPicker, disabled: controlsDisabled || reasoningPicker.disabled } : undefined),
    [controlsDisabled, reasoningPicker],
  );
  const voiceButtonTitle = !sttEnabled
    ? "语音识别已关闭"
    : voiceStatus === "recording"
      ? "停止录音并转写"
      : voiceStatus === "transcribing"
        ? "正在识别语音…"
        : `语音输入（最多 ${maxRecordingSeconds} 秒）`;
  const voiceButtonDisabled = controlsDisabled || voiceStatus === "transcribing" || !sttEnabled;
  const telemetryRibbon = useTelemetryRibbonState(isBig ? null : telemetry);
  const showExpandedRibbon = Boolean(!isBig && telemetry && telemetryRibbon.visible && !telemetryRibbon.collapsed);
  useLiveLoadingPlaceholder(
    textareaRef,
    Boolean(loading && !loadingPlaceholder && loadingPlaceholderPrefix && loadingTurnStartedAt),
    loadingPlaceholderPrefix,
    loadingTurnStartedAt,
  );
  const resolvedLoadingPlaceholder =
    loadingPlaceholder ||
    (loadingPlaceholderPrefix && loadingTurnStartedAt
      ? `${loadingPlaceholderPrefix} · ${formatElapsedTimer(Math.max(0, Date.now() - loadingTurnStartedAt))}`
      : "Hermes 正在回复…");

  return (
    <div className={s.wrapper} data-compact={compact} data-variant={variant} data-update-blocked={voiceStatus !== "idle" ? "true" : undefined}>
      {!isBig && telemetry && telemetryRibbon.visible && telemetryRibbon.collapsed ? (
        <ComposerTelemetryEar
          telemetry={telemetry}
          onExpand={() => telemetryRibbon.setCollapsed(false)}
        />
      ) : null}
      <div
        ref={composerBoxRef}
        className={s.box}
        data-part="composer-box"
        data-disabled={disabled}
        data-drag-active={dragActive}
        data-flush-bottom={flushBottom}
        data-has-ribbon={showExpandedRibbon ? "true" : undefined}
        data-variant={variant}
        onDrop={handleDrop}
        onDragEnter={handleDragEnter}
        onDragLeave={handleDragLeave}
        onDragOver={handleDragOver}
      >
        {showExpandedRibbon && telemetry ? (
          <ComposerTelemetryRibbon
            telemetry={telemetry}
            onCollapse={() => telemetryRibbon.setCollapsed(true)}
          />
        ) : null}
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

        <AttachmentTray attachments={attachments} onRemove={removeAttachment} />

        {selectedSkill ? (
          <div className={s.selectedSkillRow}>
            <div
              className={s.selectedSkillChip}
              title={`${selectedSkill.displayName} · ${selectedSkill.command}`}
            >
              <AiSkillsIcon aria-hidden="true" />
              <span className={s.selectedSkillKicker}>Skill</span>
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

        {voiceStatus !== "idle" ? (
          <div className={s.voiceActivity} role="status" aria-live="polite">
            <span className={s.voiceActivityIcon} data-status={voiceStatus}>
              {voiceStatus === "recording" ? (
                <AiVoiceIcon aria-hidden="true" />
              ) : (
                <LoadingIndicator size="xs" />
              )}
            </span>
            <span className={s.voiceActivityText}>
              {voiceStatus === "recording" ? "正在录音" : "正在识别"}
            </span>
            <span className={s.voiceActivityTime}>
              {formatVoiceElapsed(voiceElapsedSeconds)}
            </span>
            <span className={s.voiceBars} aria-hidden="true">
              {[0.5, 0.78, 1, 0.78, 0.5].map((weight, index) => (
                <span
                  key={index}
                  style={{
                    transform: `scaleY(${(0.24 + Math.min(0.7, voiceLevel * weight)).toFixed(3)})`,
                  }}
                />
              ))}
            </span>
          </div>
        ) : null}

        <textarea
          ref={textareaRef}
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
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
          placeholder={loading ? resolvedLoadingPlaceholder : resolvedPlaceholder}
          rows={1}
          className={s.textarea}
          disabled={disabled}
          aria-label="输入消息"
        />

        {skillPanelOpen ? (
          <div className={s.skillPanel} role="listbox" aria-label={skillToken ? "选择技能" : "斜杠命令"}>
            <div className={s.skillPanelHead}>
              <span>
                <AiSkillsIcon aria-hidden="true" />
                {skillToken ? "选择技能" : "斜杠命令"}
              </span>
              <small>Enter / Tab 选择，Esc 关闭</small>
            </div>
            {commandCandidates.length > 0 ? (
              <div ref={slashListRef} className={s.skillList}>
                {commandCandidates.map((candidate, index) => (
                  <button
                    key={`cmd-${candidate.token}`}
                    type="button"
                    className={s.skillOption}
                    data-active={index === skillActiveIndex}
                    data-kind="command"
                    role="option"
                    aria-selected={index === skillActiveIndex}
                    onMouseEnter={() => setSkillActiveIndex(index)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => commitCommandSelection(candidate)}
                  >
                    <span className={s.skillCommand}>
                      {candidate.command}
                      {candidate.argsHint ? ` ${candidate.argsHint}` : ""}
                    </span>
                    <span className={s.skillMain}>
                      <span className={s.skillName}>{candidate.displayName}</span>
                      <span className={s.skillDesc}>{candidate.description}</span>
                    </span>
                    <span className={s.skillMeta}>
                      {candidate.category}
                    </span>
                  </button>
                ))}
              </div>
            ) : null}
            {skillToken && skillPicker?.loading && totalCandidates === 0 ? (
              <LoadingState className={s.skillPanelState} variant="inline" label="正在读取已启用的技能…" />
            ) : skillToken && skillPicker?.error && totalCandidates === 0 ? (
              <div className={s.skillPanelState} data-tone="error">
                {skillPicker.error}
              </div>
            ) : skillToken && totalCandidates === 0 ? (
              <div className={s.skillPanelState}>没有匹配的技能</div>
            ) : skillCandidates.length > 0 ? (
              <div className={s.skillList}>
                {skillCandidates.map((candidate, index) => {
                  const combinedIndex = commandCandidates.length + index;
                  return (
                    <button
                      key={candidate.skill.name}
                      type="button"
                      className={s.skillOption}
                      data-active={combinedIndex === skillActiveIndex}
                      role="option"
                      aria-selected={combinedIndex === skillActiveIndex}
                      onMouseEnter={() => setSkillActiveIndex(combinedIndex)}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => commitSkillSelection(candidate)}
                    >
                      <span className={s.skillCommand}>{candidate.command}</span>
                      <span className={s.skillMain}>
                        <span className={s.skillName}>{candidate.displayName}</span>
                        <span className={s.skillDesc}>{candidate.description}</span>
                      </span>
                      <span className={s.skillMeta}>
                        {candidate.originLabel} · {candidate.categoryLabel}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}

        {mentionPanelOpen ? (
          <div className={s.skillPanel} role="listbox" aria-label="插入引用">
            <div className={s.skillPanelHead}>
              <span>
                <ChatMentionIcon aria-hidden="true" />
                插入引用
              </span>
              <small>Enter / Tab 选择，Esc 关闭</small>
            </div>
            {mentionLoading && mentionCandidates.length === 0 ? (
              <LoadingState className={s.skillPanelState} variant="inline" label="正在搜索…" />
            ) : mentionCandidates.length === 0 ? (
              <div className={s.skillPanelState}>没有匹配的引用</div>
            ) : (
              <div ref={mentionListRef} className={s.skillList}>
                {mentionCandidates.map((candidate, index) => (
                  <button
                    key={`${candidate.kind}-${candidate.insertText}-${index}`}
                    type="button"
                    className={s.skillOption}
                    data-active={index === mentionActiveIndex}
                    data-kind="mention"
                    role="option"
                    aria-selected={index === mentionActiveIndex}
                    onMouseEnter={() => setMentionActiveIndex(index)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => commitMentionSelection(candidate)}
                  >
                    <span className={s.skillCommand}>
                      <MentionIcon kind={candidate.kind} />
                    </span>
                    <span className={s.skillMain}>
                      <span className={s.skillName}>{candidate.display}</span>
                      {candidate.meta ? (
                        <span className={s.skillDesc}>{candidate.meta}</span>
                      ) : null}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : null}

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
              disabled={controlsDisabled}
              title="添加附件"
              aria-label="添加附件"
            >
              <CtrlPlusIcon className={s.toolIcon} aria-hidden="true" />
            </button>
            <button
              className={s.iconButton}
              type="button"
              onClick={toggleVoiceRecording}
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
            {sessionWorkspacePath !== undefined && onChangeSessionWorkspace ? (
              <button
                className={s.sessionWorkspace}
                type="button"
                data-editable="true"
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
              <span className={s.sessionWorkspace} title={workspacePath ? `${workspacePath} · 这个对话的工作区` : "这个对话没有设置工作区"}>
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
                onClick={() => void onStop()}
                disabled={disabled}
                aria-label="停止回复"
                title="停止回复"
              >
                <StopIcon />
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
                  ? `${submitLabel}（${steerable ? `Enter 立即发送，${altLabel}+Enter 排队` : "回复结束后自动发送"}）`
                  : `${submitLabel}（${submitHint}）`)}
              >
                <SendIcon />
                <span>{confirmingModel ? "确认中…" : steerable ? "立即发送" : queueing ? "排队" : "发送"}</span>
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
            if (!modelSwitchPending.current || event.nativeEvent.keyCode === 229 || event.nativeEvent.isComposing) return;
            if (!shouldSubmitComposerKey(event, effectiveSubmitShortcut)) return;
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) sendAfterModelSwitch.current = send;
          }}
          loading={modelLoading}
          error={modelError}
          failedProvider={failedProvider}
          modelOptions={visibleModelOptions}
          sessionModelStatus={sessionModelStatus}
          onRetrySessionModel={modelPicker?.onRetrySessionModel}
          selected={modelPicker?.selected}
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
