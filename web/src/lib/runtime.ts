import {
  buildWebappWsTarget,
  getWebappActiveProfile,
  getWebappBasePath,
  isGatewayWebappSurface,
  isWebappAuthRequired,
  readWebappLaunchSessionToken,
  resolveWebappApiUrl,
} from "./webapp-auth";
import {
  deferBackendVersionCheckForOfflineRuntime,
  resetVersionCheck,
  type BackendRecoveryReason,
} from "./version-check";
import type { HermesDesktopBackgroundBridge } from "./runtime-background";
export * from "./runtime-background";
import type {
  ApplyConnectionResult,
  ArtifactSandboxInfo,
  BackupExportResult,
  BackupImportInput,
  BackupImportResult,
  ConfigMigrationImportInput,
  ConfigMigrationImportResult,
  ConfigMigrationScanInput,
  ConfigMigrationScanResult,
  ConnectionConfigInput,
  ConnectionConfigView,
  ConnectionMode,
  DesktopUpdateManifestFetchResult,
  CodingAgentsCheckResult,
  EnvironmentCheckResult,
  LocalDiscoveryResult,
  LocalSubscriptionPresenceResult,
  ExportLogSnapshotInput,
  ExportLogSnapshotResult,
  ExportSessionJsonInput,
  ExportSessionJsonResult,
  FileUploadInput,
  HermesMessageMetadata,
  ImOnboardingApplyInput,
  ImOnboardingApplyResult,
  ImOnboardingBeginInput,
  ImOnboardingBeginResult,
  ImOnboardingPollInput,
  ImOnboardingPollResult,
  ImOnboardingStateInput,
  ImOnboardingStateResult,
  ProbeConnectionResult,
  OauthLoginResult,
  RuntimeInfo,
  RuntimeControlResult,
  RuntimeInstallUpdateResult,
  RuntimeUpdateCheckResult,
  SetYoloModeInput,
  SetYoloModeResult,
  SwitchProfileInput,
  SwitchProfileResult,
  TestConnectionResult,
  UiInstallUpdateResult,
  UiUpdateCheckResult,
  UiUpdateReadyPayload,
  YoloModeStatus,
} from "@hermes/protocol";

export type RuntimePlatform = "web" | "electron" | "tauri";
export type HostOS = "macos" | "windows" | "linux" | "unknown";

export interface ElectronApiRequestInput {
  path: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string | null;
}

export interface ElectronApiRequestResult {
  ok: boolean;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string;
}

export interface ElectronFilePickerResult {
  canceled: boolean;
  paths: string[];
}

export interface DownloadExternalImageInput {
  url: string;
}

export interface DownloadedImageResult {
  finalUrl: string;
  filename: string;
  mimeType: string;
  dataBase64: string;
  size: number;
}

export interface ClipboardImagePayload {
  mime: string;
  filename: string;
  dataBase64: string;
}

export type ClipboardMediaResult =
  | { kind: "files"; paths: string[] }
  | { kind: "image"; mime: string; filename: string; dataBase64: string }
  | { kind: "bundle"; paths: string[]; images: ClipboardImagePayload[] }
  | { kind: "none" };

/** 原生「保存」对话框存文件（`save_download_file`）。 */
export interface SaveDownloadFileInput {
  fileName: string;
  contentBase64: string;
}

export interface SaveDownloadFileResult {
  ok: boolean;
  canceled: boolean;
  path?: string;
  bytes: number;
  error?: string;
}

export interface ElectronSimpleResult {
  ok: boolean;
  message?: string | null;
}

export interface MemoryEntry {
  index: number;
  content: string;
}

export interface MemoryInfo {
  memory: {
    content: string;
    exists: boolean;
    lastModified: number | null;
    entries: MemoryEntry[];
    charCount: number;
    charLimit: number;
  };
  user: {
    content: string;
    exists: boolean;
    lastModified: number | null;
    charCount: number;
    charLimit: number;
  };
  stats: { totalSessions: number; totalMessages: number };
}

export interface MemoryMutationResult {
  success: boolean;
  error?: string | null;
}

export interface UiStoreSnapshot {
  kv: Record<string, unknown>;
  profile?: string;
  profileGeneration?: number;
}

export interface UiTurnStats {
  id: string;
  sessionId: string;
  gatewaySessionId?: string;
  clientMessageId?: string;
  backendMessageId?: number;
  turnIndex?: number;
  contentHash?: string;
  metadata?: HermesMessageMetadata;
  model?: string;
  provider?: string;
  startedAt?: number;
  firstTokenAt?: number;
  completedAt?: number;
  ttftMs?: number;
  durationMs?: number;
  tokensInput?: number;
  tokensOutput?: number;
  tokensTotal?: number;
  cacheRead?: number;
  cacheWrite?: number;
  reasoningTokens?: number;
  contextUsed?: number;
  contextMax?: number;
  apiCalls?: number;
  costUsd?: number;
  costStatus?: string;
  finishReason?: string;
  status?: string;
  createdAt?: number;
}

export interface UiEventInput {
  id: string;
  ts: number;
  eventName: string;
  sessionId?: string;
  source?: string;
  props?: Record<string, unknown>;
  appVersion?: string;
}

export interface ExportDebugBundleInput {
  frontendDebug?: unknown;
  rendererDiagnostics?: Record<string, unknown>;
}

export interface ExportDebugBundleResult {
  ok: boolean;
  zipPath: string;
  directoryPath: string;
  sizeBytes: number;
  includedFiles: number;
  warnings: string[];
}

export interface DesktopNotifyInput {
  kind: "approval" | "complete" | "error" | "cron" | "kanban" | "background" | "test";
  title: string;
  body: string;
  /** 设置「系统通知」开关；false 时仅做焦点判定与注意力请求。 */
  showSystemNotification: boolean;
  /** 系统通知自带的原生提示音。 */
  withSound: boolean;
  /** 「仅窗口在后台时通知」；测试按钮传 false。 */
  respectFocus: boolean;
  requestAttention: boolean;
  /** 通知对应的会话（持久化 id）；点击通知后切到该会话（#660）。 */
  sessionId?: string;
  /** 通知对应的定时任务（`档案:任务 id`）；点击通知后打开该任务的结果（同样只有 Windows 有点击回调）。 */
  cronJob?: string;
  /**
   * 回合完成 / 出错通知对应的网关会话 id（事件里的 session_id）。窗口收在托盘里时
   * Rust 可能已经替页面发过同一回合的通知（F-19），据此去重。
   */
  gatewaySessionId?: string;
  /**
   * 看板提醒对应的事件（`看板#事件 id`）。窗口收在托盘里时 Rust 可能已经替页面发过
   * 这条（src/kanban_notify.rs），据此去重。
   */
  kanbanEvent?: string;
}

/** 点击系统通知后 Rust 发来的 `desktop-notification-activated` 载荷。 */
export interface NotificationActivationPayload {
  kind: DesktopNotifyInput["kind"];
  sessionId?: string;
  cronJob?: string;
}

export interface DesktopNotifyResult {
  /** 系统通知已实际发出。 */
  delivered: boolean;
  /** 调用时主窗口是否在前台。 */
  focused: boolean;
  attentionRequested: boolean;
  /** 系统通知发送失败原因（非致命）。 */
  error?: string;
  /** Rust 已经替页面发过这一回合的通知（窗口收在托盘里时，F-19），这次没再弹。 */
  duplicate?: boolean;
}

/** 主窗口从托盘重新显示出来（F-19）：收起了多久。 */
export interface MainWindowShownPayload {
  hiddenForMs: number;
}

export interface TerminalStartInput {
  purpose?: "shell" | "gatewaySetup" | "gatewayStatus";
  cwd?: string;
  cols?: number;
  rows?: number;
  initialInput?: string;
}

export interface TerminalOpenExternalInput {
  purpose?: "shell" | "gatewaySetup" | "gatewayStatus";
  cwd?: string;
}

export interface TerminalStartResult {
  terminalId: string;
  cwd: string;
  shell: string;
  profile: string;
  hermesHome: string;
  managedRuntime?: {
    runtimeVersion: string;
    executablePath: string;
    shimDir: string;
  } | null;
}

export interface ExternalTerminalResult {
  ok: boolean;
  terminal: string;
  cwd: string;
  command: string;
}

export interface TerminalEventPayload {
  terminalId: string;
  kind: "data" | "exit" | "error";
  data?: string;
  exitCode?: number | null;
  message?: string | null;
}

// Right-rail rich preview (issue #233). Mirrors the Rust commands in
// src/commands/preview.rs and the upstream Electron preload API.
export interface ReadWorkspaceFileInput {
  /**
   * Absolute path, or relative to `root`. Must resolve inside `root` (or,
   * when `root` is empty/stale, inside the user's home subtree).
   */
  path: string;
  /**
   * Session workspace root; reads are confined to this directory. When it
   * cannot be resolved, reads are confined to the home subtree instead.
   */
  root: string;
}

export interface FilePreview {
  /** UTF-8 text content, when the file is textual. */
  text?: string;
  /** `data:<mime>;base64,...` for previewable images. */
  dataUrl?: string;
  /** Full size on disk in bytes. */
  byteSize: number;
  /** True when the content is binary (no text preview). */
  binary: boolean;
  /** True when `text` was cut at the 512 KB cap. */
  truncated: boolean;
  /**
   * True when the on-disk bytes were not valid UTF-8 and `text` is a lossy
   * (�-substituted) rendering — display-only, never editable (writing it back
   * as UTF-8 would corrupt the original encoding). Optional so older bridges
   * that don't report it stay compatible.
   */
  lossyUtf8?: boolean;
}

export interface WriteWorkspaceFileInput {
  /** Absolute path, or relative to `root`. Must resolve inside `root`. */
  path: string;
  /** Session workspace root; writes are confined to this directory. */
  root: string;
  /** New UTF-8 file content. */
  content: string;
}

export interface WriteWorkspaceFileResult {
  /** Canonical path actually written. */
  path: string;
}

export interface WatchPreviewFileResult {
  watchId: string;
}

export interface PreviewFileChangedPayload {
  watchId: string;
  path: string;
}

export interface DesktopFileDropPayload {
  phase: "enter" | "over" | "drop" | "leave";
  paths: string[];
  position?: {
    x: number;
    y: number;
  };
}

// ── Git review pane (issue #328) ─────────────────────────────────────────────

export type ReviewScope = "uncommitted" | "branch" | "lastTurn";

export interface ReviewFile {
  path: string;
  added: number;
  removed: number;
  /** Single-letter git status (`M`/`A`/`D`/`R`/`?` …). */
  status: string;
  staged: boolean;
}

export interface ReviewList {
  files: ReviewFile[];
  /** merge-base for `branch` scope, else null. */
  base: string | null;
  /** Whether the path is inside a git work tree (backend `rev-parse` verdict). */
  isRepo: boolean;
}

export interface ReviewPrInfo {
  url: string;
  state: string;
  number: number;
}

export interface ReviewShipInfo {
  /** gh is installed AND authenticated (the PR action can run). */
  ghReady: boolean;
  pr: ReviewPrInfo | null;
}

export interface ReviewCommitContext {
  diff: string;
  recent: string;
}

/** Bridge to the Rust git commands backing the review pane. Reads degrade to
 *  empty/null on a non-repo / missing tool; mutations reject so the UI can toast. */
export interface HermesGitReviewBridge {
  list(input: { repoPath: string; scope: ReviewScope; baseRef: string | null }): Promise<ReviewList>;
  diff(input: {
    repoPath: string;
    filePath: string;
    scope: ReviewScope;
    baseRef: string | null;
    staged: boolean;
  }): Promise<string>;
  stage(input: { repoPath: string; filePath: string | null }): Promise<{ ok: boolean }>;
  unstage(input: { repoPath: string; filePath: string | null }): Promise<{ ok: boolean }>;
  revert(input: { repoPath: string; filePath: string | null }): Promise<{ ok: boolean }>;
  revParse(input: { repoPath: string; ref?: string | null }): Promise<string | null>;
  commit(input: { repoPath: string; message: string; push: boolean }): Promise<{ ok: boolean }>;
  commitContext(input: { repoPath: string }): Promise<ReviewCommitContext>;
  push(input: { repoPath: string }): Promise<{ ok: boolean }>;
  shipInfo(input: { repoPath: string }): Promise<ReviewShipInfo>;
  createPr(input: { repoPath: string }): Promise<{ url: string }>;
}

// ── Worktree / branch / status (issue #327) ──────────────────────────────────

export interface Worktree {
  path: string;
  branch: string | null;
  isMain: boolean;
  detached: boolean;
  locked: boolean;
}

export interface WorktreeAddResult {
  path: string;
  branch: string;
  repoRoot: string;
}

export interface GitBranch {
  name: string;
  checkedOut: boolean;
  isDefault: boolean;
  worktreePath: string | null;
}

export interface RepoStatus {
  branch: string | null;
  defaultBranch: string | null;
  detached: boolean;
  ahead: number;
  behind: number;
  staged: number;
  unstaged: number;
  untracked: number;
  conflicted: number;
  changed: number;
  added: number;
  removed: number;
}

export interface HermesGitWorktreeBridge {
  list(input: { repoPath: string }): Promise<Worktree[]>;
  add(input: {
    repoPath: string;
    name?: string | null;
    branch?: string | null;
    base?: string | null;
    existingBranch?: string | null;
  }): Promise<WorktreeAddResult>;
  remove(input: { repoPath: string; worktreePath: string; force?: boolean }): Promise<{
    removed: string;
  }>;
}

export interface HermesGitBranchBridge {
  list(input: { repoPath: string }): Promise<GitBranch[]>;
  switch(input: { repoPath: string; branch: string }): Promise<{ branch: string }>;
}

export interface HermesGitBridge {
  review: HermesGitReviewBridge;
  worktree: HermesGitWorktreeBridge;
  branch: HermesGitBranchBridge;
  repoStatus(input: { repoPath: string }): Promise<RepoStatus | null>;
}

declare global {
  interface Window {
    __HERMES_SESSION_TOKEN__?: string;
    __TAURI_INTERNALS__?: unknown;
    __HERMES_RUNTIME__?: {
      platform?: RuntimePlatform;
      apiBaseUrl?: string;
      /** Actual dashboard API origin even in Vite dev, where apiBaseUrl is intentionally hidden. */
      dashboardApiBaseUrl?: string;
      gatewayUrl?: string;
      sessionToken?: string;
      /** Kernel version from the active managed runtime install record. */
      kernelVersion?: string;
      currentProfile?: string;
      /** Authoritative monotonic native profile_generation from AppState (R5 P0). */
      profileGeneration?: number;
      /** "managed" for desktop-owned runtime, "local"/"remote" for attached backends. */
      connectionMode?: ConnectionMode;
      principal?: string;
      backendReady?: boolean;
      /** True while the managed dashboard is intentionally restarting (profile switch, update, etc.). */
      backendRestarting?: boolean;
      /** Why only the offline repair shell is mounted instead of the backend UI. */
      backendRecoveryReason?: BackendRecoveryReason;
      backendRecoveryDetail?: string;
      guideState?: import("@hermes/protocol").GuideState;
      managedRuntimeDesiredState?: import("@hermes/protocol").ManagedRuntimeDesiredState;
      managedRuntimeLifecycleState?: import("@hermes/protocol").ManagedRuntimeLifecycleState;
      /** Running as the portable (unzip-and-run) desktop distribution. */
      portable?: boolean;
      /** UI is running in a system browser through the desktop loopback relay. */
      browserCompanion?: boolean;
      /** Connected to a canonical session-authority Gateway (`hermes-gateway-v1`) using native tickets. */
      nativeGateway?: boolean;
    };
    hermesDesktop?: HermesDesktopBackgroundBridge & {
      windowType: "electron" | "tauri";
      /** Fatal compatibility/error dialog + force-quit the app. */
      fatalErrorAndExit?(input: { title: string; message: string }): Promise<never>;
      request(input: ElectronApiRequestInput): Promise<ElectronApiRequestResult>;
      externalRequest?(input: ElectronApiRequestInput): Promise<ElectronApiRequestResult>;
      uploadFile?(input: FileUploadInput): Promise<ElectronApiRequestResult>;
      downloadExternalImage?(input: DownloadExternalImageInput): Promise<DownloadedImageResult>;
      readClipboardMedia?(): Promise<ClipboardMediaResult>;
      pickFiles?(): Promise<ElectronFilePickerResult>;
      pickDirectory?(): Promise<ElectronFilePickerResult>;
      requestMicrophoneAccess?(): Promise<boolean>;
      getMicrophoneBlocked?(): Promise<boolean>;
      resetMicrophonePermission?(): Promise<void>;
      createWorkspaceProject?(): Promise<ElectronFilePickerResult>;
      openWorkspacePath?(input: { path: string }): Promise<ElectronApiRequestResult>;
      /** 在 Finder / 资源管理器里选中看板附件（只认附件目录里的文件，不打开它）。 */
      revealKanbanAttachment?(input: { path: string }): Promise<void>;
      openExternalUrl?(input: { url: string }): Promise<ElectronSimpleResult>;
      openBrowserCompanion?(): Promise<{ ok: boolean; url: string; port: number }>;
      exportLogSnapshot?(input: ExportLogSnapshotInput): Promise<ExportLogSnapshotResult>;
      exportSessionJson?(input: ExportSessionJsonInput): Promise<ExportSessionJsonResult>;
      /** 弹「保存」对话框，把内容（base64）存成本机文件。群聊附件下载用。 */
      saveDownloadFile?(input: SaveDownloadFileInput): Promise<SaveDownloadFileResult>;
      /** Artifact 本地 Loopback 预览沙箱信息（端口、nonce、纯离线标志）。 */
      artifactSandboxInfo?(): Promise<ArtifactSandboxInfo>;
      /** 持久化并即时切换 Artifact 预览沙箱纯离线模式，无需重启。 */
      setArtifactSandboxOffline?(offline: boolean): Promise<ArtifactSandboxInfo>;
      /** 在系统访达/资源管理器中定位并显示本地文件或目录。 */
      revealInFileManager?(path: string): Promise<void>;
      /** 仅放行本机沙箱 URL 或合法 https:// 外链，在系统浏览器中打开。 */
      openArtifactInBrowser?(url: string): Promise<void>;
      /** 弹出系统另存为对话框，将 base64 产物内容写出到本机；取消返回 null。 */
      saveArtifactExport?(defaultFilename: string, contentBase64: string): Promise<string | null>;
      exportDebugBundle?(input?: ExportDebugBundleInput): Promise<ExportDebugBundleResult>;
      environmentCheck?(): Promise<EnvironmentCheckResult>;
      codingAgentsCheck?(): Promise<CodingAgentsCheckResult>;
      localGatewaysDiscover?(): Promise<LocalDiscoveryResult>;
      localSubscriptionsDiscover?(forceRefresh?: boolean): Promise<LocalSubscriptionPresenceResult>;
      importAllowlistedEnvKey?(envVar: string): Promise<string | null>;
      checkDesktopUpdate?(): Promise<DesktopUpdateManifestFetchResult>;
      getUpdateConfig?(): Promise<import("@hermes/protocol").UpdateConfigSnapshot>;
      setUpdateConfig?(config: import("@hermes/protocol").UpdateConfig): Promise<import("@hermes/protocol").UpdateConfigSnapshot>;
      importUpdateInvitation?(input: import("@hermes/protocol").ImportUpdateInvitationInput): Promise<import("@hermes/protocol").UpdateConfigSnapshot>;
      getUpdateCredentialStatus?(): Promise<import("@hermes/protocol").UpdateCredentialStatus>;
      /** 内置内核的消息网关看门狗在做什么；外接内核时是 off。 */
      managedGatewayStatus?(): Promise<{ phase: "off" | "starting" | "running" | "paused" | "stopped" }>;
      /**
       * 群聊页「启动群聊服务」：App 跑在非 default 档案上时由桌面端从根目录起网关（顺带恢复被暂停的档案），
       * handled 为 true；其余情况什么都不做，返回 false，由 dashboard 的重启来起。出错时 reject，消息给用户看。
       */
      startManagedGateway?(): Promise<{ handled: boolean }>;
      softwareUpdateSnapshot?(): Promise<import("@hermes/protocol").SoftwareUpdateState>;
      softwareUpdateCheck?(component?: import("@hermes/protocol").SoftwareUpdateComponent): Promise<import("@hermes/protocol").SoftwareUpdateState>;
      softwareUpdateDownload?(): Promise<import("@hermes/protocol").SoftwareUpdateState>;
      softwareUpdateRollback?(component: "runtime" | "ui"): Promise<import("@hermes/protocol").SoftwareUpdateState>;
      softwareUpdateCancel?(): Promise<import("@hermes/protocol").SoftwareUpdateState>;
      softwareUpdateApply?(): Promise<import("@hermes/protocol").SoftwareUpdateState>;
      softwareUpdateAcknowledge?(): Promise<import("@hermes/protocol").SoftwareUpdateState>;
      onSoftwareUpdateState?(handler: (state: import("@hermes/protocol").SoftwareUpdateState) => void): () => void;
      appUpdateCheck?(): Promise<import("@hermes/protocol").AppUpdateCheckResult>;
      appUpdatePending?(): Promise<import("@hermes/protocol").AppUpdatePendingResult>;
      appUpdateDownload?(): Promise<import("@hermes/protocol").AppUpdateDownloadResult>;
      appUpdateInstall?(): Promise<import("@hermes/protocol").AppUpdateInstallResult>;
      onAppUpdateProgress?(handler: (payload: import("@hermes/protocol").AppUpdateProgressPayload) => void): () => void;
      /** Track B UI hot update: signed web-dist zip swap without restarting the
       *  kernel. The Rust side reloads the window after a successful install;
       *  the `ui-update-ready` listener is the renderer-side fallback. */
      uiCheckUpdate?(): Promise<UiUpdateCheckResult>;
      uiInstallUpdate?(): Promise<UiInstallUpdateResult>;
      uiRollback?(): Promise<UiInstallUpdateResult>;
      onUiUpdateReady?(handler: (payload: UiUpdateReadyPayload) => void): () => void;
      onNotificationActivated?(handler: (payload: NotificationActivationPayload) => void): () => void;
      hotUpdateBackend?(input: { sourceRoot?: string; skipGit?: boolean }): Promise<import("@hermes/protocol").HotUpdateBackendResult>;
      onHotUpdateProgress?(handler: (payload: import("@hermes/protocol").HotUpdateProgressPayload) => void): () => void;
      getRuntimeConfig?(): Window["__HERMES_RUNTIME__"];
      /** Authoritative async IPC read of native AppState runtime config (R5 P0). */
      fetchRuntimeConfig?(): Promise<Partial<NonNullable<Window["__HERMES_RUNTIME__"]>>>;
      refreshGatewayUrl?(): Promise<{ gatewayUrl: string; sessionToken?: string }>;
      getRuntimeInfo?(): Promise<RuntimeInfo>;
      checkRuntimeUpdate?(): Promise<RuntimeUpdateCheckResult>;
      installRuntimeUpdate?(): Promise<RuntimeInstallUpdateResult>;
      rollbackRuntime?(): Promise<RuntimeInstallUpdateResult>;
      exportProfileBackup?(): Promise<BackupExportResult>;
      importProfileBackup?(input?: BackupImportInput): Promise<BackupImportResult>;
      switchProfile?(input: SwitchProfileInput): Promise<SwitchProfileResult>;
      getConnectionConfig?(): Promise<ConnectionConfigView>;
      saveConnectionConfig?(input: ConnectionConfigInput): Promise<ConnectionConfigView>;
      applyConnectionConfig?(input: ConnectionConfigInput): Promise<ApplyConnectionResult>;
      testConnectionConfig?(input: ConnectionConfigInput): Promise<TestConnectionResult>;
      getDesktopControlState?(): Promise<RuntimeControlResult>;
      setGuideState?(guideState: import("@hermes/protocol").GuideState): Promise<RuntimeControlResult>;
      installManagedRuntime?(): Promise<RuntimeControlResult>;
      startManagedRuntime?(): Promise<RuntimeControlResult>;
      stopManagedRuntime?(): Promise<RuntimeControlResult>;
      restartManagedRuntime?(): Promise<RuntimeControlResult>;
      uninstallManagedRuntime?(): Promise<RuntimeControlResult>;
      reinstallManagedRuntime?(): Promise<RuntimeControlResult>;
      probeConnectionConfig?(remoteUrl: string): Promise<ProbeConnectionResult>;
      connectionOauthLogin?(remoteUrl: string): Promise<OauthLoginResult>;
      connectionPasswordLogin?(input: {
        remoteUrl: string;
        provider: string;
        username: string;
        password: string;
      }): Promise<OauthLoginResult>;
      connectionAuthMe?(remoteUrl: string): Promise<OauthLoginResult>;
      connectionOauthLogout?(remoteUrl: string): Promise<void>;
      scanConfigMigration?(input?: ConfigMigrationScanInput): Promise<ConfigMigrationScanResult>;
      importConfigMigration?(input: ConfigMigrationImportInput): Promise<ConfigMigrationImportResult>;
      getYoloMode?(): Promise<YoloModeStatus>;
      setYoloMode?(input: SetYoloModeInput): Promise<SetYoloModeResult>;
      imOnboardingState?(input: ImOnboardingStateInput): Promise<ImOnboardingStateResult>;
      imOnboardingBegin?(input: ImOnboardingBeginInput): Promise<ImOnboardingBeginResult>;
      imOnboardingPoll?(input: ImOnboardingPollInput): Promise<ImOnboardingPollResult>;
      imOnboardingApply?(input: ImOnboardingApplyInput): Promise<ImOnboardingApplyResult>;
      readMemory?(): Promise<MemoryInfo>;
      addMemoryEntry?(content: string, guard?: { expectedProfile?: string; expectedProfileGeneration?: number }): Promise<MemoryMutationResult>;
      updateMemoryEntry?(index: number, content: string, guard?: { expectedProfile?: string; expectedProfileGeneration?: number }): Promise<MemoryMutationResult>;
      removeMemoryEntry?(index: number, guard?: { expectedProfile?: string; expectedProfileGeneration?: number }): Promise<boolean>;
      writeUserProfile?(content: string, guard?: { expectedProfile?: string; expectedProfileGeneration?: number }): Promise<MemoryMutationResult>;
      soulStoreRead?(input: { profile: string; name: string }): Promise<string | null>;
      soulStoreWrite?(input: { profile: string; name: string; content: string }): Promise<boolean>;
      soulStoreRemove?(input: { profile: string; name: string }): Promise<boolean>;
      uiStoreSnapshot?(): Promise<UiStoreSnapshot>;
      uiStoreSetKv?(input: { key: string; value: unknown; profile?: string }): Promise<boolean>;
      uiStoreRemoveKv?(input: { key: string; profile?: string }): Promise<boolean>;
      uiStoreRecordTurnStats?(input: UiTurnStats): Promise<boolean>;
      uiStoreGetTurnStats?(input: { sessionId: string }): Promise<UiTurnStats[]>;
      uiStoreGetTurnStatsWindow?(input: { sinceMs?: number; limit?: number }): Promise<UiTurnStats[]>;
      uiStoreRecordEvent?(input: UiEventInput): Promise<boolean>;
      desktopNotify?(input: DesktopNotifyInput): Promise<DesktopNotifyResult>;
      terminalStart?(input: TerminalStartInput): Promise<TerminalStartResult>;
      terminalOpenExternal?(input: TerminalOpenExternalInput): Promise<ExternalTerminalResult>;
      terminalWrite?(input: { terminalId: string; data: string }): Promise<boolean>;
      terminalResize?(input: { terminalId: string; cols: number; rows: number }): Promise<boolean>;
      terminalClose?(input: { terminalId: string }): Promise<boolean>;
      onTerminalOutput?(handler: (event: TerminalEventPayload) => void): () => void;
      readFileDataUrl?(path: string): Promise<string>;
      readWorkspaceFile?(input: ReadWorkspaceFileInput): Promise<FilePreview>;
      writeWorkspaceFile?(input: WriteWorkspaceFileInput): Promise<WriteWorkspaceFileResult>;
      /** Git ops backing the review pane (issue #328). */
      git?: HermesGitBridge;
      watchPreviewFile?(input: { path: string }): Promise<WatchPreviewFileResult>;
      stopPreviewFileWatch?(input: { watchId: string }): Promise<boolean>;
      onPreviewFileChanged?(handler: (payload: PreviewFileChangedPayload) => void): () => void;
      onFileDrop?(handler: (payload: DesktopFileDropPayload) => void): () => void;
      onSystemResume?(handler: () => void): () => void;
      /** 主窗口从托盘重新显示出来（Rust `main-window-shown`，F-19）。 */
      onMainWindowShown?(handler: (payload: MainWindowShownPayload) => void): () => void;
      /** Native webview page zoom (reflows layout + viewport) for the interface
       *  scale setting. Fire-and-forget; far better than CSS `zoom`, which leaves
       *  viewport units un-scaled and overflows the fixed window. */
      setUiZoom?(factor: number): void;
    };
  }
}

function trimTrailingSlash(value: string): string {
  return value.endsWith("/") ? value.slice(0, -1) : value;
}

export function detectHostOS(): HostOS {
  if (typeof navigator === "undefined") return "unknown";
  const platform = navigator.platform || "";
  const userAgent = navigator.userAgent || "";
  const probe = `${platform} ${userAgent}`.toLowerCase();
  if (probe.includes("mac")) return "macos";
  if (probe.includes("win")) return "windows";
  if (probe.includes("linux") || probe.includes("x11")) return "linux";
  return "unknown";
}

export function applyHostOSToDOM(os: HostOS = detectHostOS()): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.hermesHostOs = os;
  if (document.body) document.body.dataset.hermesHostOs = os;
}

export const runtime = {
  get platform(): RuntimePlatform {
    if (typeof window === "undefined") return "web";
    if (window.__HERMES_RUNTIME__?.platform) return window.__HERMES_RUNTIME__.platform;
    if (window.__TAURI_INTERNALS__) return "tauri";
    return "web";
  },

  getSessionToken(): string | undefined {
    if (isGatewayWebappSurface()) {
      return isWebappAuthRequired() ? undefined : (readWebappLaunchSessionToken() ?? window.__HERMES_SESSION_TOKEN__);
    }
    return window.__HERMES_RUNTIME__?.sessionToken ?? window.__HERMES_SESSION_TOKEN__;
  },
  isGatewayWebapp: isGatewayWebappSurface,
  isAuthRequired: isWebappAuthRequired,
  getBasePath: getWebappBasePath,
  getConnectionMode(): ConnectionMode {
    return window.__HERMES_RUNTIME__?.connectionMode ?? "managed";
  },
  isManaged(): boolean { return this.getConnectionMode() === "managed"; },
  isLocalConnection(): boolean { return this.getConnectionMode() === "local"; },
  isRemote(): boolean { return this.getConnectionMode() === "remote"; },
  isAttached(): boolean { return this.getConnectionMode() !== "managed"; },
  isNativeGateway(): boolean {
    return window.__HERMES_RUNTIME__?.nativeGateway === true || isGatewayWebappSurface();
  },

  isBackendReady(): boolean {
    return window.__HERMES_RUNTIME__?.backendReady ?? true;
  },

  isBackendRestarting(): boolean {
    return window.__HERMES_RUNTIME__?.backendRestarting === true;
  },

  getGuideState(): import("@hermes/protocol").GuideState {
    if (typeof window === "undefined") return "completed";
    return window.__HERMES_RUNTIME__?.guideState ?? "completed";
  },

  applyRuntimeControlResult(result: RuntimeControlResult): void {
    if (!window.__HERMES_RUNTIME__) return;
    // Managed-runtime control snapshots are also shown while attached to an
    // external backend. In that mode they must not overwrite the external
    // backend's readiness/recovery gate. For managed mode, preserve the
    // intentional-offline exemption after stop/uninstall refreshes.
    if (window.__HERMES_RUNTIME__.connectionMode !== "local"
      && window.__HERMES_RUNTIME__.connectionMode !== "remote"
      && !(window.__HERMES_RUNTIME__.backendRecoveryReason === "managed-backend-unreachable"
        && result.desiredState === "running")) {
      if (window.__HERMES_RUNTIME__.backendReady !== result.backendReady) resetVersionCheck();
      window.__HERMES_RUNTIME__.backendReady = result.backendReady;
      window.__HERMES_RUNTIME__.backendRestarting = false;
      if (!result.backendReady && result.desiredState !== "running") {
        deferBackendVersionCheckForOfflineRuntime();
        window.__HERMES_RUNTIME__.backendRecoveryReason = "managed-runtime-offline";
        window.__HERMES_RUNTIME__.backendRecoveryDetail = undefined;
      } else {
        window.__HERMES_RUNTIME__.backendRecoveryReason = undefined;
        window.__HERMES_RUNTIME__.backendRecoveryDetail = undefined;
      }
    }
    window.__HERMES_RUNTIME__.guideState = result.guideState;
    window.__HERMES_RUNTIME__.managedRuntimeDesiredState = result.desiredState;
    window.__HERMES_RUNTIME__.managedRuntimeLifecycleState = result.lifecycleState;
    window.dispatchEvent(new Event("hermes-runtime-changed"));
  },

  /** True when running as the portable (unzip-and-run) desktop distribution. */
  isPortable(): boolean {
    return window.__HERMES_RUNTIME__?.portable ?? false;
  },

  getApiUrl(path: string): string {
    const baseUrl = window.__HERMES_RUNTIME__?.apiBaseUrl;
    if (!baseUrl) return isGatewayWebappSurface() ? resolveWebappApiUrl(path) : path;
    return `${trimTrailingSlash(baseUrl)}${path.startsWith("/") ? path : `/${path}`}`;
  },
  getGatewayUrl(): string {
    if (window.__HERMES_RUNTIME__?.gatewayUrl) return window.__HERMES_RUNTIME__.gatewayUrl;
    if (isGatewayWebappSurface()) return buildWebappWsTarget("/api/ws");
    const url = new URL("/api/ws", window.location.href);
    url.protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const token = this.getSessionToken();
    if (token) url.searchParams.set("token", token);
    return url.toString();
  },

  async refreshGatewayUrl(): Promise<string> {
    if (window.hermesDesktop?.refreshGatewayUrl) {
      try {
        const result = await window.hermesDesktop.refreshGatewayUrl();
        if (window.__HERMES_RUNTIME__) {
          window.__HERMES_RUNTIME__.gatewayUrl = result.gatewayUrl;
          if (result.sessionToken) {
            window.__HERMES_RUNTIME__.sessionToken = result.sessionToken;
          }
        }
        return result.gatewayUrl;
      } catch {}
    }
    return this.getGatewayUrl();
  },

  // 桌面端启动时由主进程把 sticky default 通过 --hermes-current-profile arg
  // 推过来；web 模式下没有这个值，调用方可以走 GET /api/profiles/active
  // 来 fallback。
  getCurrentProfile(): string | undefined {
    return window.__HERMES_RUNTIME__?.currentProfile ?? getWebappActiveProfile();
  },

  isProfileGenerationStale(profileGeneration?: number): boolean {
    const latest = window.__HERMES_RUNTIME__?.profileGeneration;
    return (
      typeof latest === "number" &&
      typeof profileGeneration === "number" &&
      profileGeneration < latest
    );
  },

  // 切换档案保留当前 GatewayLink、后端地址和认证状态。
  applySwitchProfileResult(result: SwitchProfileResult): boolean {
    if (!result.ok || !result.profileName || !window.__HERMES_RUNTIME__) return false;
    if (this.isProfileGenerationStale(result.profileGeneration)) return false;
    window.__HERMES_RUNTIME__.currentProfile = result.profileName;
    if (typeof result.profileGeneration === "number") {
      window.__HERMES_RUNTIME__.profileGeneration = result.profileGeneration;
    }
    return true;
  },

  // After set_yolo_mode restarts the managed runtime, the session token rotated
  // and the gateway URL/port may have shifted. Adopt the new values so the next
  // transport call and WebSocket reconnect use the live dashboard.
  applyYoloRestartResult(result: SetYoloModeResult): void {
    if (!result.ok || !result.restarted || !window.__HERMES_RUNTIME__) return;
    // Managed runtime was restarted; re-verify its version on next contact.
    resetVersionCheck();
    if (result.apiBaseUrl) {
      // In Vite dev `apiBaseUrl` is intentionally undefined (relative paths go
      // through the proxy); only refresh it when production already set it.
      if (window.__HERMES_RUNTIME__.apiBaseUrl) {
        window.__HERMES_RUNTIME__.apiBaseUrl = result.apiBaseUrl;
      }
      window.__HERMES_RUNTIME__.dashboardApiBaseUrl = result.apiBaseUrl;
    }
    if (result.gatewayUrl) window.__HERMES_RUNTIME__.gatewayUrl = result.gatewayUrl;
    if (result.sessionToken) window.__HERMES_RUNTIME__.sessionToken = result.sessionToken;
  },
  applyConfigMigrationResult(result: ConfigMigrationImportResult): void {
    if (!result.ok || !window.__HERMES_RUNTIME__) return;
    // Migration may have swapped the backend/profile under us.
    resetVersionCheck();
    if (result.apiBaseUrl) {
      if (window.__HERMES_RUNTIME__.apiBaseUrl) {
        window.__HERMES_RUNTIME__.apiBaseUrl = result.apiBaseUrl;
      }
      window.__HERMES_RUNTIME__.dashboardApiBaseUrl = result.apiBaseUrl;
    }
    if (result.gatewayUrl) window.__HERMES_RUNTIME__.gatewayUrl = result.gatewayUrl;
    if (result.sessionToken) window.__HERMES_RUNTIME__.sessionToken = result.sessionToken;
    if (result.targetProfileName) window.__HERMES_RUNTIME__.currentProfile = result.targetProfileName;
  },
  applyBackupImportResult(result: BackupImportResult): boolean {
    if ((!result.ok && !result.recoveredPreviousProfile) || !window.__HERMES_RUNTIME__) return false;
    const active = window.__HERMES_RUNTIME__;
    if (this.isProfileGenerationStale(result.profileGeneration)) return false;
    if (
      result.ok &&
      result.targetProfileName &&
      typeof active.profileGeneration === "number" &&
      typeof result.profileGeneration === "number" &&
      result.profileGeneration === active.profileGeneration &&
      active.currentProfile &&
      active.currentProfile !== result.targetProfileName
    ) {
      return false;
    }
    if (typeof result.profileGeneration === "number") {
      active.profileGeneration = result.profileGeneration;
    }
    if (result.ok && result.softSwitched) {
      if (result.targetProfileName) active.currentProfile = result.targetProfileName;
      return true;
    }
    // Backup restore may have switched backend/profile; re-verify.
    resetVersionCheck();
    if (result.apiBaseUrl) {
      if (active.apiBaseUrl) {
        active.apiBaseUrl = result.apiBaseUrl;
      }
      active.dashboardApiBaseUrl = result.apiBaseUrl;
    }
    if (result.gatewayUrl) active.gatewayUrl = result.gatewayUrl;
    if (result.sessionToken) active.sessionToken = result.sessionToken;
    if (result.ok && result.targetProfileName) active.currentProfile = result.targetProfileName;
    return true;
  },
};
