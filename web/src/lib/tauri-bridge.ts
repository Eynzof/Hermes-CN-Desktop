import { matchesAction } from "./keymap";
// Tauri v2 IPC bridge.
//
// Wraps @tauri-apps/api/core::invoke() calls to match the hermesDesktop API
// surface. On initialization, populates window.hermesDesktop so that ALL
// existing call sites (settings.tsx, projects.tsx, goose-composer.tsx, etc.)
// work without any changes.

import { markBridgeAnchor, markVersionVerified } from "./startup-perf";
import type { StartupStatus } from "./tauri-bridge-parts/startup-progress";
import { detectHostOS, runtime } from "./runtime";
import { externalMemory } from "./tauri-bridge-parts/external-memory";
import { mcpDiscovery } from "./tauri-bridge-parts/mcp-discovery";
import { tauriRuntimeBridge } from "./tauri-bridge-parts/runtime-bridge";
import type {
  ApiRequestInput,
  ApiRequestResult,
  ArtifactSandboxInfo,
  ExportLogSnapshotInput,
  ExportLogSnapshotResult,
  ExportSessionJsonInput,
  ExportSessionJsonResult,
  FilePickerResult,
  FileUploadInput,
  GuideState,
  SeedProfileCuratedSkillsResult,
} from "@hermes/protocol";
import type {
  ClassifiedDroppedPath,
  ClipboardFile,
  ClipboardMediaResult,
  WebMemory,
  DesktopNotifyInput,
  DesktopNotifyResult,
  DesktopFileDropPayload,
  DownloadExternalImageInput,
  DownloadedImageResult,
  FilePreview,
  MainWindowShownPayload,
  PreviewFileChangedPayload,
  ReadWorkspaceFileInput,
  ExportDebugBundleInput,
  ExportDebugBundleResult,
  ExternalRequestInput,
  ExternalTerminalResult,
  TerminalEventPayload,
  TerminalOpenExternalInput,
  TerminalStartInput,
  TerminalStartResult,
  UiEventInput,
  UiStoreSnapshot,
  UiTurnStats,
  UiTurnStatsWindowQuery,
  VerifyRemoteConfigManifestInput,
  VerifyRemoteConfigManifestResult,
  WatchPreviewFileResult,
  WriteWorkspaceFileInput,
  WriteWorkspaceFileResult,
  HermesGitBridge,
  SaveDownloadFileInput,
  SaveDownloadFileResult,
} from "./runtime";
import {
  assertCompatible,
  deferBackendVersionCheckForOfflineRuntime,
  recordRuntimeKernelVersion,
  resetVersionCheck,
  verifyBackendVersion,
  type BackendRecoveryReason,
} from "./version-check";
import {
  clearPeColdStartContext,
  consumeForcePeFlag,
  setPeColdStartContext,
} from "./tauri-bridge-parts/pe-handoff";

import {
  arrayBufferToBase64,
  ensureInvoke,
  installTauriRejectionGuard,
  invokeCommand,
  isTauriDevMode,
  normalizeFileDropPayload,
  normalizeTauriInvokeError,
  safeUnlisten,
  type TauriFileDropEventPayload,
  type TauriIpcError,
} from "./tauri-bridge-parts/ipc-helpers";
import {
  resolveBootstrapOverlayTone,
  showBootstrapOverlay,
  type BootstrapOverlay,
  type BootstrapOverlayTone,
} from "./tauri-bridge-parts/bootstrap-overlay";
import {
  registerEarlyTrayNavigateListener,
  tauriBackgroundBridge,
} from "./tauri-bridge-parts/background-bridge";

export {
  arrayBufferToBase64,
  isTauriDevMode,
  normalizeTauriInvokeError,
  resolveBootstrapOverlayTone,
  showBootstrapOverlay,
};
export type { BootstrapOverlayTone, SeedProfileCuratedSkillsResult, TauriIpcError };

export async function seedProfileCuratedSkills(
  profileName?: string | null,
): Promise<SeedProfileCuratedSkillsResult | null> {
  if (typeof window === "undefined") return null;
  const seed = window.hermesDesktop?.seedProfileCuratedSkills;
  if (typeof seed !== "function") return null;
  return seed(profileName ?? null);
}

export async function classifyDroppedPaths(paths: string[]): Promise<ClassifiedDroppedPath[] | null> {
  if (typeof window === "undefined") return null;
  const classify = window.hermesDesktop?.classifyDroppedPaths;
  if (typeof classify !== "function") return null;
  try {
    return await classify(paths);
  } catch {
    return null;
  }
}

export interface NetworkProxyConfig {
  schemaVersion: 1;
  mode: "system" | "manual" | "direct";
  manual: {
    scheme: "http" | "https" | "socks5";
    host: string;
    port: number;
    credentialRef: null;
  };
  bypass: string[];
}

export type NetworkProxyTarget = "duckduckgo" | "xai";

export interface NetworkProxyTestResult {
  target: NetworkProxyTarget;
  status:
    | "ok"
    | "target_responded_auth_or_limit"
    | "proxy_unreachable"
    | "protocol_mismatch"
    | "proxy_auth_required"
    | "tls_error"
    | "timeout"
    | "bypassed_direct"
    | "conflict_blocked";
  elapsedMs: number;
  route: "direct" | "proxy" | "none";
  httpStatus?: number;
}

export interface NetworkProxyStatus {
  config: NetworkProxyConfig;
  savedVersion: number;
  desktopVersion: number;
  system: {
    source: "environment" | "macos" | "windows" | "mixed" | "none";
    configured: boolean;
    scheme: "http" | "https" | "socks5" | "socks5h" | null;
    pacOrComplex: boolean;
  };
  conflicts: Array<{ key: string; source: "environment" | "dotenv" }>;
  managed: boolean;
  /** Null when the local control channel cannot verify the running owner. */
  gatewayRunning: boolean | null;
  /** Launch version, independent of Core's per-transport verification. */
  gatewayVersion: number | null;
  gatewayRestartRequired: boolean;
  gatewayError: string | null;
  excludedTransports: Array<"tauriUpdater" | "webView" | "remoteGateway" | "webSocket">;
}

export interface NetworkProxyBridge {
  proxyGetStatus(): Promise<NetworkProxyStatus>;
  proxyTestDraft(input: { config: NetworkProxyConfig; target: NetworkProxyTarget }): Promise<NetworkProxyTestResult>;
  proxySaveConfig(input: { config: NetworkProxyConfig; restartGateway?: boolean }): Promise<NetworkProxyStatus>;
  proxyResetToSystem(input?: { restartGateway?: boolean }): Promise<NetworkProxyStatus>;
}

export const networkProxyBridge: NetworkProxyBridge = {
  proxyGetStatus: () => invokeCommand("proxy_get_status"),
  proxyTestDraft: ({ config, target }) => invokeCommand("proxy_test_draft", { config, target }),
  proxySaveConfig: ({ config, restartGateway = false }) =>
    invokeCommand("proxy_save_config", { config, restartGateway }),
  proxyResetToSystem: ({ restartGateway = false } = {}) =>
    invokeCommand("proxy_reset_to_system", { restartGateway }),
};

const feedbackBridge: import("./feedback").FeedbackBridge = {
  feedbackGetConfig: () => invokeCommand("feedback_get_config"),
  prepareFeedbackPreview: (input) => invokeCommand("prepare_feedback_preview", { input }),
  submitFeedback: (input) => invokeCommand("submit_feedback", { input }),
  exportFeedbackFallback: (input) => invokeCommand("export_feedback_fallback", { input }),
  feedbackGetStatus: ({ ticketId, ticketToken }) => invokeCommand("feedback_get_status", { ticketId, ticketToken }),
  feedbackPostReply: ({ ticketId, ticketToken, body }) => invokeCommand("feedback_post_reply", { ticketId, ticketToken, body }),
};

const computerUseBridge: import("./computer-use").ComputerUseBridge = {
  computerUseDriverInfo: () => invokeCommand("computer_use_driver_info"),
  computerUseInstallDriver: ({ force = false } = {}) =>
    invokeCommand("computer_use_install_driver", { force }),
  computerUseUninstallDriver: () => invokeCommand("computer_use_uninstall_driver"),
  computerUsePrepareMacosApp: () => invokeCommand("computer_use_prepare_macos_app"),
  computerUseOpenPermissionSettings: (input) =>
    invokeCommand("computer_use_open_permission_settings", { target: input.target }),
  computerUseRevealDriverApp: () => invokeCommand("computer_use_reveal_driver_app"),
  computerUseResetMacosPermissions: () => invokeCommand("computer_use_reset_macos_permissions"),
  onComputerUseInstallProgress(handler) {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<import("./computer-use").ComputerUseInstallProgressPayload>(
          "computer-use:install-progress",
          (event) => {
            handler(event.payload);
          },
        ))
      .then((fn) => {
        if (disposed) safeUnlisten(fn);
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      safeUnlisten(unlisten);
    };
  },
};

const tauriBridge = {
  ...feedbackBridge,
  ...computerUseBridge,
  ...networkProxyBridge,
  ...(detectHostOS() === "windows" && window.location.origin === __DESKTOP_IDENTITY__.windowsOrigin ? {
    getMicrophoneBlocked: () => invokeCommand<boolean>("windows_microphone_permission", { reset: false }),
    resetMicrophonePermission: async () => {
      await invokeCommand<boolean>("windows_microphone_permission", { reset: true });
    },
  } : {}),
  windowType: "tauri" as const,

  async fatalErrorAndExit(input: { title: string; message: string }): Promise<never> {
    return invokeCommand("fatal_error_and_exit", { input });
  },

  async request(input: ApiRequestInput): Promise<ApiRequestResult> {
    return invokeCommand("api_request", { input });
  },

  async externalRequest(input: ExternalRequestInput): Promise<ApiRequestResult> {
    return invokeCommand("external_request", { input });
  },

  async verifyRemoteConfigManifest(
    input: VerifyRemoteConfigManifestInput,
  ): Promise<VerifyRemoteConfigManifestResult> {
    return invokeCommand("verify_remote_config_manifest", { input });
  },

  async verifyRemoteConfigExtensionsManifest(
    input: VerifyRemoteConfigManifestInput,
  ): Promise<VerifyRemoteConfigManifestResult> {
    return invokeCommand("verify_remote_config_extensions_manifest", { input });
  },

  async uploadFile(input: FileUploadInput): Promise<ApiRequestResult> {
    const base64 = arrayBufferToBase64(input.data);
    return invokeCommand("upload_file", {
      input: {
        sessionId: input.sessionId,
        name: input.name,
        type: input.type,
        data: base64,
        profile: input.profile,
        kanbanTask: input.kanbanTask,
        kanbanBoard: input.kanbanBoard,
      },
    });
  },

  async downloadExternalImage(input: DownloadExternalImageInput): Promise<DownloadedImageResult> {
    return invokeCommand("download_external_image", { input });
  },

  async readClipboardMedia(): Promise<ClipboardMediaResult> {
    return invokeCommand("read_clipboard_media");
  },

  async readClipboardFiles(): Promise<ClipboardFile[]> {
    if (runtime.platform !== "tauri" || runtime.isRemote()) return [];
    return invokeCommand("read_clipboard_files");
  },

  async webMemoryStatus(): Promise<WebMemory | null> {
    if (runtime.platform !== "tauri") return null;
    return invokeCommand("web_memory_status");
  },

  async setLowMemoryTarget(low: boolean): Promise<boolean> {
    if (runtime.platform !== "tauri" || detectHostOS() !== "windows") return false;
    return invokeCommand("set_low_memory_target", { low });
  },

  async exitFlushAck(done: boolean): Promise<void> {
    if (runtime.platform !== "tauri" || detectHostOS() !== "macos") return;
    return invokeCommand("exit_flush_ack", { done });
  },

  async swapWebProcess(): Promise<boolean> {
    if (runtime.platform !== "tauri" || detectHostOS() !== "macos") return false;
    return invokeCommand("swap_web_process");
  },

  async pickFiles(): Promise<FilePickerResult> {
    return invokeCommand("pick_files");
  },

  async pickDirectory(): Promise<FilePickerResult> {
    return invokeCommand("pick_directory");
  },

  async classifyDroppedPaths(paths: string[]): Promise<ClassifiedDroppedPath[] | null> {
    if (runtime.platform !== "tauri") return null;
    if (!paths.length) return [];
    try {
      return await invokeCommand<ClassifiedDroppedPath[]>("classify_dropped_paths", { paths });
    } catch {
      return null;
    }
  },

  async createWorkspaceProject(): Promise<FilePickerResult> {
    return invokeCommand("create_workspace_project");
  },

  onFileDrop(handler: (payload: DesktopFileDropPayload) => void): () => void {
    let unlisten: (() => void) | null = null;
    let disposed = false;

    import("@tauri-apps/api/webview")
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent((event) => {
          handler(normalizeFileDropPayload(event.payload as TauriFileDropEventPayload));
        }))
      .then((fn) => {
        if (disposed) {
          safeUnlisten(fn);
        } else {
          unlisten = fn;
        }
      })
      .catch((error) => {
        console.warn("Failed to register Tauri file drop handler", error);
      });

    return () => {
      disposed = true;
      safeUnlisten(unlisten);
    };
  },

  async openWorkspacePath(input: { path: string }): Promise<ApiRequestResult> {
    return invokeCommand("open_workspace_path", { input });
  },

  async revealKanbanAttachment(input: { path: string }): Promise<void> {
    return invokeCommand("kanban_reveal_attachment", { input });
  },

  async openExternalUrl(input: { url: string }): Promise<{ ok: boolean; message?: string | null }> {
    return invokeCommand("open_external_url", { input });
  },

  async openBrowserCompanion(): Promise<{ ok: boolean; url: string; port: number }> {
    return invokeCommand("open_browser_companion");
  },

  async toggleDevtools(): Promise<void> {
    return invokeCommand("toggle_devtools");
  },

  async exportLogSnapshot(input: ExportLogSnapshotInput): Promise<ExportLogSnapshotResult> {
    return invokeCommand("export_log_snapshot", { input });
  },

  async exportSessionJson(input: ExportSessionJsonInput): Promise<ExportSessionJsonResult> {
    return invokeCommand("export_session_json", { input });
  },

  async saveDownloadFile(input: SaveDownloadFileInput): Promise<SaveDownloadFileResult> {
    return invokeCommand("save_download_file", { input });
  },

  async grantArtifactPreview(input: { profile: string; slug: string; version: number }): Promise<ArtifactSandboxInfo> {
    return invokeCommand("grant_artifact_preview", { input });
  },

  async artifactSandboxInfo(): Promise<ArtifactSandboxInfo> {
    return invokeCommand("artifact_sandbox_info");
  },

  async setArtifactSandboxOffline(offline: boolean): Promise<ArtifactSandboxInfo> {
    return invokeCommand("set_artifact_sandbox_offline", { offline });
  },

  async revealInFileManager(path: string): Promise<void> {
    return invokeCommand("reveal_in_file_manager", { path });
  },

  async openArtifactInBrowser(url: string): Promise<void> {
    return invokeCommand("open_artifact_in_browser", { url });
  },

  async saveArtifactExport(defaultFilename: string, contentBase64: string): Promise<string | null> {
    return invokeCommand("save_artifact_export", { defaultFilename, contentBase64 });
  },

  async exportDebugBundle(input?: ExportDebugBundleInput): Promise<ExportDebugBundleResult> {
    const inv = await ensureInvoke();
    return inv("export_debug_bundle", { input: input ?? null });
  },

  ...tauriRuntimeBridge,
  externalMemory,
  mcpDiscovery,

  async readMemory() {
    return invokeCommand("read_memory");
  },

  async addMemoryEntry(content: string, guard?: { expectedProfile?: string; expectedProfileGeneration?: number }) {
    return invokeCommand("add_memory_entry", { content, ...guard });
  },

  async updateMemoryEntry(index: number, content: string, guard?: { expectedProfile?: string; expectedProfileGeneration?: number }) {
    return invokeCommand("update_memory_entry", { index, content, ...guard });
  },

  async removeMemoryEntry(index: number, guard?: { expectedProfile?: string; expectedProfileGeneration?: number }) {
    return invokeCommand("remove_memory_entry", { index, ...guard });
  },

  async writeUserProfile(content: string, guard?: { expectedProfile?: string; expectedProfileGeneration?: number }) {
    return invokeCommand("write_user_profile", { content, ...guard });
  },

  async soulStoreRead(input: { profile: string; name: string }): Promise<string | null> {
    return invokeCommand("soul_store_read", { input });
  },

  async soulStoreWrite(input: { profile: string; name: string; content: string }): Promise<boolean> {
    return invokeCommand("soul_store_write", { input });
  },

  async soulStoreRemove(input: { profile: string; name: string }): Promise<boolean> {
    return invokeCommand("soul_store_remove", { input });
  },

  async uiStoreSnapshot(): Promise<UiStoreSnapshot> {
    return invokeCommand("ui_store_snapshot");
  },

  async uiStoreSetKv(input: { key: string; value: unknown; profile?: string }): Promise<boolean> {
    return invokeCommand("ui_store_set_kv", { input });
  },

  async uiStoreRemoveKv(input: { key: string; profile?: string }): Promise<boolean> {
    return invokeCommand("ui_store_remove_kv", { input });
  },

  async uiStoreRecordTurnStats(input: UiTurnStats): Promise<boolean> {
    return invokeCommand("ui_store_record_turn_stats", { input });
  },

  async uiStoreGetTurnStats(input: { sessionId: string; profile?: string }): Promise<UiTurnStats[]> {
    return invokeCommand("ui_store_get_turn_stats", { input });
  },

  async uiStoreGetTurnStatsWindow(input: UiTurnStatsWindowQuery): Promise<UiTurnStats[]> {
    return invokeCommand("ui_store_get_turn_stats_window", { input });
  },

  async uiStoreRecordEvent(input: UiEventInput): Promise<boolean> {
    return invokeCommand("ui_store_record_event", { input });
  },

  async autostartStatus(): Promise<import("@/lib/runtime").AutostartStatus> {
    return invokeCommand("autostart_status");
  },

  async setAutostart(enabled: boolean): Promise<import("@/lib/runtime").AutostartStatus> {
    return invokeCommand("set_autostart", { enabled });
  },

  ...tauriBackgroundBridge,

  async desktopNotify(input: DesktopNotifyInput): Promise<DesktopNotifyResult> {
    return invokeCommand("desktop_notify", { input });
  },

  async terminalStart(input: TerminalStartInput): Promise<TerminalStartResult> {
    return invokeCommand("terminal_start", { input });
  },

  async terminalOpenExternal(input: TerminalOpenExternalInput): Promise<ExternalTerminalResult> {
    return invokeCommand("terminal_open_external", { input });
  },

  async terminalWrite(input: { terminalId: string; data: string }): Promise<boolean> {
    return invokeCommand("terminal_write", { input });
  },

  async terminalResize(input: { terminalId: string; cols: number; rows: number }): Promise<boolean> {
    return invokeCommand("terminal_resize", { input });
  },

  async terminalClose(input: { terminalId: string }): Promise<boolean> {
    return invokeCommand("terminal_close", { input });
  },

  onTerminalOutput(handler: (event: TerminalEventPayload) => void): () => void {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<TerminalEventPayload>("terminal-output", (event) => {
          handler(event.payload);
        }))
      .then((fn) => {
        if (disposed) safeUnlisten(fn);
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      safeUnlisten(unlisten);
    };
  },

  async readWorkspaceFile(input: ReadWorkspaceFileInput): Promise<FilePreview> {
    return invokeCommand("read_workspace_file", { input });
  },

  async readAttachmentDataUrl(path: string): Promise<string> {
    return invokeCommand("read_attachment_data_url", { input: { path } });
  },

  async readMediaDataUrl(path: string, profile: string): Promise<string> {
    return invokeCommand("read_media_data_url", { input: { path, profile } });
  },

  async writeWorkspaceFile(input: WriteWorkspaceFileInput): Promise<WriteWorkspaceFileResult> {
    return invokeCommand("write_workspace_file", { input });
  },
  // Git ops backing the review pane (issue #328). Mirrors the upstream
  // `window.hermesDesktop.git.review.*` shape so the ported review logic reads
  // naturally; each method forwards to a Rust command that shells `git`/`gh`.
  git: {
    review: {
      list: (input) => invokeCommand("git_review_list", { input }),
      diff: (input) => invokeCommand("git_review_diff", { input }),
      stage: (input) => invokeCommand("git_review_stage", { input }),
      unstage: (input) => invokeCommand("git_review_unstage", { input }),
      revert: (input) => invokeCommand("git_review_revert", { input }),
      revParse: (input) => invokeCommand("git_review_rev_parse", { input }),
      commit: (input) => invokeCommand("git_review_commit", { input }),
      commitContext: (input) => invokeCommand("git_review_commit_context", { input }),
      push: (input) => invokeCommand("git_review_push", { input }),
      shipInfo: (input) => invokeCommand("git_review_ship_info", { input }),
      createPr: (input) => invokeCommand("git_review_create_pr", { input }),
    },
    // Worktree / branch / status ops backing the projects sidebar (issue #327).
    worktree: {
      list: (input) => invokeCommand("git_worktree_list", { input }),
      add: (input) => invokeCommand("git_worktree_add", { input }),
      remove: (input) => invokeCommand("git_worktree_remove", { input }),
    },
    branch: {
      list: (input) => invokeCommand("git_branch_list", { input }),
      switch: (input) => invokeCommand("git_branch_switch", { input }),
    },
    repoStatus: (input) => invokeCommand("git_repo_status", { input }),
  } satisfies HermesGitBridge,

  async watchPreviewFile(input: ReadWorkspaceFileInput): Promise<WatchPreviewFileResult> {
    return invokeCommand("watch_preview_file", { input });
  },

  async stopPreviewFileWatch(input: { watchId: string }): Promise<boolean> {
    return invokeCommand("stop_preview_file_watch", { input });
  },

  onPreviewFileChanged(handler: (payload: PreviewFileChangedPayload) => void): () => void {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<PreviewFileChangedPayload>("preview-file-changed", (event) => {
          handler(event.payload);
        }))
      .then((fn) => {
        if (disposed) safeUnlisten(fn);
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      safeUnlisten(unlisten);
    };
  },

  onSystemResume(handler: () => void): () => void {
    // Emitted by Rust's native system_resume watcher thread when wall time jumps
    // across OS sleep (immune to WebView tray-minimization throttling).
    let unlisten: (() => void) | null = null;
    let disposed = false;
    import("@tauri-apps/api/event")
      .then(({ listen }) => listen("system-resume", handler))
      .then((fn) => {
        if (disposed) safeUnlisten(fn);
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      safeUnlisten(unlisten);
    };
  },

  onMainWindowShown(handler: (payload: MainWindowShownPayload) => void): () => void {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<MainWindowShownPayload>("main-window-shown", (event) => {
          handler(event.payload);
        }))
      .then((fn) => {
        if (disposed) safeUnlisten(fn);
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      safeUnlisten(unlisten);
    };
  },

  setUiZoom(factor: number): void {
    // Native webview page zoom (WKWebView setPageZoom / WebView2 ZoomFactor /
    // WebKitGTK zoom_level). Unlike CSS `zoom`, page zoom reflows the layout and
    // scales the viewport, so `100vw`/`100vh` keep matching the window and the
    // interface-scale setting no longer clips the right edge / bottom status bar.
    import("@tauri-apps/api/webview")
      .then(({ getCurrentWebview }) => getCurrentWebview().setZoom(factor))
      .catch((error) => {
        console.warn("Failed to apply webview zoom", error);
      });
  },
};

interface BootConfig {
  apiBaseUrl: string;
  gatewayUrl: string;
  sessionToken?: string;
  kernelVersion?: string;
  currentProfile: string;
  profileGeneration?: number;
  connectionMode?: "managed" | "local" | "remote";
  portable?: boolean;
  nativeGateway?: boolean;
  backendReady?: boolean;
  backendRestarting?: boolean;
  guideState?: GuideState;
  managedRuntimeDesiredState?: import("@hermes/protocol").ManagedRuntimeDesiredState;
  managedRuntimeLifecycleState?: import("@hermes/protocol").ManagedRuntimeLifecycleState;
  hostPlatform?: string;
  hostArch?: string;
  platformArch?: string;
  startup?: StartupStatus;
  startupSampleClaimed?: boolean;
  managedRuntimeError?: string;
}

interface BootstrapWaitResult {
  config: BootConfig;
  failed?: {
    message: string;
    stage?: string;
  };
}

// Subscribe, then re-read to close the snapshot/listener gap. Never let
// polling overlap itself or resurrect an overlay after completion.
async function waitForBootstrap(initial: BootConfig, overlay: BootstrapOverlay): Promise<BootstrapWaitResult> {
  const { listen } = await import("@tauri-apps/api/event");
  return new Promise((resolve) => {
    let unlisten: (() => void) | null = null;
    let timer: number | undefined;
    let settled = false;
    let reading = false;
    let refresh = false;
    let checkedLegacyError = false;
    let latestConfig = initial;
    let lastStage = initial.startup?.phase ?? "checking-env";

    const stop = () => {
      settled = true;
      window.clearTimeout(timer);
      safeUnlisten(unlisten);
    };
    const fail = (detail: string) => {
      if (settled) return;
      stop();
      // Hand off cold-start failures straight into React OfflineShell (PE mode)
      // instead of locking the user inside the bare DOM bootstrap overlay.
      resolve({
        config: latestConfig,
        failed: { message: detail, stage: lastStage },
      });
    };
    const accept = (config: BootConfig) => {
      if (settled) return;
      latestConfig = config;
      if (!shouldWaitForManagedRuntimeConfig(config)) {
        stop();
        resolve({ config });
      } else if (config.startup?.phase === "error" || config.managedRuntimeError) {
        fail(config.managedRuntimeError || config.startup?.message || "内核启动失败");
      } else if (config.startup) {
        const { phase, message } = config.startup;
        lastStage = phase;
        overlay.update(phase, message, config.startup);
      }
    };
    const check = async () => {
      if (settled) return;
      window.clearTimeout(timer);
      if (reading) {
        refresh = true;
        return;
      }
      reading = true;
      try {
        const config = await invokeCommand<BootConfig>("get_runtime_config");
        accept(config);
        // Older shells lack startup snapshots. Keep their pre-subscription
        // error recovery without hashing the executable on every poll.
        if (!settled && !config.startup && !initial.startup && !checkedLegacyError) {
          checkedLegacyError = true;
          void invokeCommand<{ lastError?: string }>("runtime_info")
            .then((info) => {
              if (!settled && info.lastError) fail(info.lastError);
              // If registration failed, the legacy query remains the only
              // error signal. Never let it hold up a ready config.
              if (!unlisten) checkedLegacyError = false;
            })
            .catch(() => { checkedLegacyError = false; });
        }
      } catch {
        // IPC can be briefly unavailable during a webview recovery.
      } finally {
        reading = false;
        if (!settled) {
          timer = window.setTimeout(check, refresh ? 0 : 1000);
          refresh = false;
        }
      }
    };

    accept(initial);
    if (settled) return;
    listen<StartupStatus>("runtime-status", ({ payload }) => {
      if (settled) return;
      if (payload.phase === "error") {
        latestConfig = { ...latestConfig, startup: payload };
        return fail(payload.message);
      }
      lastStage = payload.phase;
      overlay.update(payload.phase, payload.message, payload);
      if (payload.phase === "ready" || payload.phase === "ready-offline") void check();
    }).then((fn) => {
      if (settled) return safeUnlisten(fn);
      unlisten = fn;
      void check();
    }, check);
  });
}

// Developer mode ships enabled in release builds (the `devtools` Cargo feature),
// so the WebView inspector can be opened at runtime. Bind it to the keyboard
// shortcuts every browser already uses so users can pop devtools without a menu:
//   - F12                        (all platforms)
//   - Cmd + Option + I  on macOS
//   - Ctrl + Shift + I  on Windows / Linux
// The matching hint lives on the About page (web/src/routes/settings.tsx).
export function isDevtoolsShortcut(event: KeyboardEvent): boolean {
  return !event.defaultPrevented && matchesAction("app.devtools", event);
}

let devtoolsShortcutBound = false;

function registerDevtoolsShortcut(): void {
  if (devtoolsShortcutBound || typeof window === "undefined") return;
  if (typeof window.addEventListener !== "function") return;
  devtoolsShortcutBound = true;
  window.addEventListener(
    "keydown",
    (event) => {
      if (!isDevtoolsShortcut(event)) return;
      event.preventDefault();
      void invokeCommand("toggle_devtools").catch((error) => {
        console.warn("Failed to toggle devtools", error);
      });
    },
    // Capture phase so app-level key handlers can't swallow the shortcut first.
    { capture: true },
  );
}

let contextMenuGuardBound = false;

/**
 * Keep WebView2's / WKWebView's native menu (Back, Reload, Inspect, …) out of
 * the app (#468). Text inputs and selected text keep it, so copy / paste via
 * right-click still work. Devtools stay reachable through the shortcut above.
 */
export function shouldKeepNativeContextMenu(target: EventTarget | null, selection: string): boolean {
  if (selection.trim()) return true;
  const element = typeof Element !== "undefined" && target instanceof Element ? target : null;
  if (!element) return false;
  return Boolean(
    element.closest("input, textarea, select, [contenteditable=''], [contenteditable='true'], .xterm"),
  );
}

function registerContextMenuGuard(): void {
  if (contextMenuGuardBound || typeof window === "undefined") return;
  if (typeof window.addEventListener !== "function") return;
  contextMenuGuardBound = true;
  window.addEventListener("contextmenu", (event) => {
    if (event.defaultPrevented) return;
    const selection = window.getSelection?.()?.toString() ?? "";
    if (shouldKeepNativeContextMenu(event.target, selection)) return;
    event.preventDefault();
  });
}

// Older shells may omit flags from the get_runtime_config snapshot.
interface RuntimeConfig {
  portable?: boolean;
  nativeGateway?: boolean;
  telemetryDisabled?: boolean;
}

function runtimeFlags(config: RuntimeConfig) {
  return {
    portable: config.portable ?? false,
    nativeGateway: config.nativeGateway ?? false,
    telemetryDisabled: config.telemetryDisabled === true,
  };
}

export function shouldWaitForManagedRuntimeConfig(config: {
  apiBaseUrl?: string;
  backendReady?: boolean;
  connectionMode?: "managed" | "local" | "remote";
  managedRuntimeDesiredState?: import("@hermes/protocol").ManagedRuntimeDesiredState;
}): boolean {
  if (config.apiBaseUrl) return false;
  const connectionMode = config.connectionMode ?? "managed";
  const managedRuntimeShouldRun =
    connectionMode === "managed" &&
    (config.managedRuntimeDesiredState ?? "running") === "running";
  return config.backendReady !== false || managedRuntimeShouldRun;
}

export async function installTauriBridge(overlay?: BootstrapOverlay): Promise<void> {
  // Install before any React component mounts a Tauri event listener, so the
  // StrictMode mount→unmount teardown race can't leak an unhandled rejection.
  installTauriRejectionGuard();
  registerEarlyTrayNavigateListener();

  clearPeColdStartContext();
  const forcedPe = consumeForcePeFlag();
  let config: BootConfig;
  let coldStartFailure: { message: string; stage?: string; forced?: boolean } | undefined;

  if (forcedPe) {
    config = await invokeCommand<BootConfig>("get_runtime_config", { claimStartup: true }).catch(
      (): BootConfig => ({
        apiBaseUrl: "",
        gatewayUrl: "",
        currentProfile: "default",
        connectionMode: "managed",
        backendReady: false,
      }),
    );
    coldStartFailure = { message: "已手动进入 PE 修复模式", stage: "forced-pe", forced: true };
  } else {
    config = await invokeCommand<BootConfig>("get_runtime_config", { claimStartup: true });
  }
  const claimed = config.startupSampleClaimed === true && config.guideState !== "pending";

  // Dev mode: WebView loads from Vite dev server (http://localhost:9545).
  // Don't set apiBaseUrl/gatewayUrl — let the browser use relative URLs that
  // go through Vite's proxy, just like web mode. This avoids cross-origin
  // issues with the gateway WebSocket (a browser-native API that can't
  // go through the Tauri IPC bridge). Still inject sessionToken in dev: managed
  // runtime builds may not have dashboard web_dist, so Vite cannot reliably
  // scrape the token from Dashboard /; authenticated REST calls still need the
  // token header while using the relative proxy URL.
  // Production Tauri v2 can also load bundled assets from an
  // `http://*.localhost` origin on Windows, so URL protocol is not a
  // reliable dev/prod signal. Use Vite's explicit build mode instead.
  const isDevMode = isTauriDevMode();

  const waitingForBoot = !forcedPe && shouldWaitForManagedRuntimeConfig(config);
  if (waitingForBoot) {
    const splash = overlay ?? showBootstrapOverlay();
    const waitResult = await waitForBootstrap(config, splash);
    config = waitResult.config;
    if (waitResult.failed) {
      coldStartFailure = waitResult.failed;
      // Refresh latest runtime config snapshot (profile / hermesHome / flags)
      // when available, without blocking PE handoff if IPC fails.
      config = await invokeCommand<BootConfig>("get_runtime_config").catch(() => config);
    }
    if (!overlay) splash.dismiss();
  }

  markBridgeAnchor(config.startup, claimed);
  // Mount the bridge before the version gate so that a mismatch can use the
  // native fatal-error dialog via hermesDesktop.fatalErrorAndExit. The bridge
  // is fully functional through Tauri invoke; window.__HERMES_RUNTIME__ is set
  // after the version check so the platform guard still sees the Tauri context.
  (window as any).hermesDesktop = tauriBridge;

  // Reset any stale version check state, then verify before we let the React
  // app run against this backend. Managed runtime cold-start failures hand off
  // directly into PE mode (OfflineShell); external connection failures also
  // mount the recovery UI. Pass apiBaseUrl explicitly because
  // window.__HERMES_RUNTIME__ is not populated yet.
  resetVersionCheck();
  recordRuntimeKernelVersion(config.kernelVersion);
  const connectionMode = config.connectionMode ?? "managed";
  const managedRuntimeIntentionallyOffline =
    connectionMode === "managed" &&
    config.backendReady === false &&
    !config.apiBaseUrl &&
    (config.managedRuntimeDesiredState ?? "running") !== "running";
  let backendRecoveryReason: BackendRecoveryReason | undefined;
  let backendRecoveryDetail: string | undefined;
  if (coldStartFailure) {
    deferBackendVersionCheckForOfflineRuntime();
    backendRecoveryReason = "managed-backend-unreachable";
    backendRecoveryDetail = coldStartFailure.message;
    // Backend cold-start failures and forced PE entries must not populate
    // frontendError, otherwise Rust failure_stage() misclassifies them as
    // "主界面加载失败" and duplicates snapshot.last_error.
    setPeColdStartContext({
      summary: coldStartFailure.message,
      stage: coldStartFailure.stage,
      forced: coldStartFailure.forced,
    });
  } else if (managedRuntimeIntentionallyOffline) {
    deferBackendVersionCheckForOfflineRuntime();
    backendRecoveryReason = "managed-runtime-offline";
  } else {
    overlay?.update("ready", "", waitingForBoot ? config.startup : undefined);
    const versionState = await verifyBackendVersion(config.apiBaseUrl, { connectionMode, startup: true });
    if (versionState.kind === "deferred") {
      backendRecoveryReason = versionState.reason;
      backendRecoveryDetail = versionState.detail;
    } else if (versionState.kind !== "ok") {
      assertCompatible();
      throw new Error("桌面端初始化时版本校验失败");
    }
  }

  markVersionVerified(Boolean(backendRecoveryReason));
  // Attached local/remote mode must keep the real URLs even in Vite dev: the
  // Vite proxy targets the managed dashboard port (9120), so relative URLs
  // would route traffic to the wrong backend. Managed dev still hides URLs and
  // uses the proxy as before.
  const hideUrlsForViteProxy = isDevMode && connectionMode === "managed";

  window.__HERMES_RUNTIME__ = {
    platform: "tauri" as const,
    apiBaseUrl: hideUrlsForViteProxy ? undefined : config.apiBaseUrl,
    dashboardApiBaseUrl: config.apiBaseUrl,
    gatewayUrl: hideUrlsForViteProxy ? undefined : config.gatewayUrl,
    sessionToken: config.sessionToken,
    kernelVersion: config.kernelVersion,
    currentProfile: config.currentProfile,
    profileGeneration: config.profileGeneration,
    connectionMode,
    ...runtimeFlags(config),
    backendReady: backendRecoveryReason
      ? false
      : config.backendReady ?? Boolean(config.apiBaseUrl),
    backendRestarting: config.backendRestarting === true,
    backendRecoveryReason,
    backendRecoveryDetail,
    guideState:
      coldStartFailure && config.guideState === "pending"
        ? "deferred"
        : (config.guideState ?? "completed"),
    managedRuntimeDesiredState: config.managedRuntimeDesiredState ?? "running",
    managedRuntimeLifecycleState: config.managedRuntimeLifecycleState ?? "running",
    hostPlatform: config.hostPlatform,
    hostArch: config.hostArch,
    platformArch: config.platformArch,
  };

  registerDevtoolsShortcut();
  registerContextMenuGuard();
  const { listen } = await import("@tauri-apps/api/event");
  await listen("managed-runtime-changed", () => {
    void tauriBridge.refreshGatewayUrl().catch((error) => {
      console.error("Cannot refresh the recovered managed runtime", error);
    });
  });
}
