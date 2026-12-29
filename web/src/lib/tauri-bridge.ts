// Tauri v2 IPC bridge.
//
// Wraps @tauri-apps/api/core::invoke() calls to match the hermesDesktop API
// surface. On initialization, populates window.hermesDesktop so that ALL
// existing call sites (settings.tsx, projects.tsx, goose-composer.tsx, etc.)
// work without any changes.

import { resetRememberedChatPaths } from "./chat-route-memory";
import { closeExistingGateway, forceExistingGatewayReconnect } from "./gateway-client";
import { flushUiStore } from "./ui-store";
import { detectHostOS } from "./runtime";
import { runWithRuntimeTransition } from "./runtime-transition";
import {
  importConfigMigrationWithTransition,
  importProfileBackupWithTransition,
  refreshGatewayUrlWithTransition,
  setYoloModeWithTransition,
} from "./tauri-bridge-parts/transition-helpers";

import type {
  ApiRequestInput,
  ApiRequestResult,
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
  DesktopUpdateManifestFetchResult,
  CodingAgentsCheckResult,
  EnvironmentCheckResult,
  LocalDiscoveryResult,
  LocalSubscriptionPresenceResult,
  ExportLogSnapshotInput,
  ExportLogSnapshotResult,
  ExportSessionJsonInput,
  ExportSessionJsonResult,
  FilePickerResult,
  FileUploadInput,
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
  GuideState,
  RuntimeInstallUpdateResult,
  RuntimeUpdateCheckResult,
  SetYoloModeInput,
  SetYoloModeResult,
  SwitchProfileInput,
  SwitchProfileResult,
  TestConnectionResult,
  UpdateConfig,
  UpdateConfigSnapshot,
  ImportUpdateInvitationInput,
  UpdateCredentialStatus,
  AppUpdateCheckResult,
  AppUpdateDownloadResult,
  AppUpdatePendingResult,
  AppUpdateInstallResult,
  AppUpdateProgressPayload,
  HotUpdateBackendResult,
  HotUpdateProgressPayload,
  UiInstallUpdateResult,
  UiUpdateCheckResult,
  UiUpdateReadyPayload,
  YoloModeStatus,
} from "@hermes/protocol";
import type {
  ClipboardMediaResult,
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
  ExternalTerminalResult,
  TerminalEventPayload,
  TerminalOpenExternalInput,
  TerminalStartInput,
  TerminalStartResult,
  UiEventInput,
  UiStoreSnapshot,
  UiTurnStats,
  WatchPreviewFileResult,
  WriteWorkspaceFileInput,
  WriteWorkspaceFileResult,
  HermesGitBridge,
  SaveDownloadFileInput,
  SaveDownloadFileResult,
} from "./runtime";
import { BUILD_COMMIT } from "./build-info";
import {
  assertCompatible,
  deferBackendVersionCheckForOfflineRuntime,
  recordRuntimeKernelVersion,
  resetVersionCheck,
  verifyBackendVersion,
  type BackendRecoveryReason,
} from "./version-check";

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
export type { BootstrapOverlayTone, TauriIpcError };

const tauriBridge = {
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

  async externalRequest(input: ApiRequestInput): Promise<ApiRequestResult> {
    return invokeCommand("external_request", { input });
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

  async pickFiles(): Promise<FilePickerResult> {
    return invokeCommand("pick_files");
  },

  async pickDirectory(): Promise<FilePickerResult> {
    return invokeCommand("pick_directory");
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

  async environmentCheck(): Promise<EnvironmentCheckResult> {
    return invokeCommand("environment_check");
  },

  async codingAgentsCheck(): Promise<CodingAgentsCheckResult> {
    return invokeCommand("coding_agents_check");
  },

  async localGatewaysDiscover(): Promise<LocalDiscoveryResult> {
    return invokeCommand("local_gateways_discover");
  },

  async localSubscriptionsDiscover(forceRefresh?: boolean): Promise<LocalSubscriptionPresenceResult> {
    return invokeCommand("local_subscriptions_discover", {
      forceRefresh: forceRefresh ?? false,
    });
  },

  async importAllowlistedEnvKey(envVar: string): Promise<string | null> {
    return invokeCommand("import_allowlisted_env_key", { envVar });
  },

  async checkDesktopUpdate(): Promise<DesktopUpdateManifestFetchResult> {
    return invokeCommand("desktop_check_update");
  },

  async getUpdateConfig(): Promise<UpdateConfigSnapshot> {
    return invokeCommand("get_update_config");
  },

  async setUpdateConfig(config: UpdateConfig): Promise<UpdateConfigSnapshot> {
    return invokeCommand("set_update_config", { input: { config } });
  },

  async importUpdateInvitation(input: ImportUpdateInvitationInput): Promise<UpdateConfigSnapshot> {
    return invokeCommand("import_update_invitation", { input });
  },

  async getUpdateCredentialStatus(): Promise<UpdateCredentialStatus> {
    return invokeCommand("get_update_credential_status");
  },

  async managedGatewayStatus(): Promise<{ phase: "off" | "starting" | "running" | "paused" | "stopped" }> {
    return invokeCommand("managed_gateway_status");
  },

  async startManagedGateway(): Promise<{ handled: boolean }> {
    return invokeCommand("start_managed_gateway");
  },

  async softwareUpdateSnapshot(): Promise<import("@hermes/protocol").SoftwareUpdateState> {
    return invokeCommand("software_update_snapshot");
  },
  async softwareUpdateCheck(component: import("@hermes/protocol").SoftwareUpdateComponent = "all"): Promise<import("@hermes/protocol").SoftwareUpdateState> {
    return invokeCommand("software_update_check", { component });
  },
  async softwareUpdateDownload(): Promise<import("@hermes/protocol").SoftwareUpdateState> {
    return invokeCommand("software_update_download");
  },
  async softwareUpdateRollback(component: "runtime" | "ui"): Promise<import("@hermes/protocol").SoftwareUpdateState> {
    return runWithRuntimeTransition(
      { kind: "runtime-update", overlayMode: "when-offline", timeoutMs: 0 },
      () => invokeCommand("software_update_rollback", { component }),
    );
  },
  async softwareUpdateCancel(): Promise<import("@hermes/protocol").SoftwareUpdateState> {
    return invokeCommand("software_update_cancel");
  },
  async softwareUpdateApply(): Promise<import("@hermes/protocol").SoftwareUpdateState> {
    return runWithRuntimeTransition(
      { kind: "runtime-update", overlayMode: "when-offline", timeoutMs: 0 },
      () => invokeCommand("software_update_apply"),
    );
  },
  async softwareUpdateAcknowledge(): Promise<import("@hermes/protocol").SoftwareUpdateState> {
    return invokeCommand("software_update_acknowledge", { sourceCommit: BUILD_COMMIT });
  },
  onSoftwareUpdateState(handler: (state: import("@hermes/protocol").SoftwareUpdateState) => void): () => void {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    import("@tauri-apps/api/event").then(({ listen }) =>
      listen<import("@hermes/protocol").SoftwareUpdateState>("software-update-state", (event) => handler(event.payload)),
    ).then((fn) => { if (disposed) safeUnlisten(fn); else unlisten = fn; }).catch(() => {});
    return () => { disposed = true; safeUnlisten(unlisten); };
  },

  async appUpdateCheck(): Promise<AppUpdateCheckResult> {
    return invokeCommand("app_update_check");
  },

  async appUpdatePending(): Promise<AppUpdatePendingResult> {
    return invokeCommand("app_update_pending");
  },

  async appUpdateDownload(): Promise<AppUpdateDownloadResult> {
    return invokeCommand("app_update_download");
  },

  async appUpdateInstall(): Promise<AppUpdateInstallResult> {
    return invokeCommand("app_update_install");
  },

  async hotUpdateBackend(input: {
    sourceRoot?: string;
    skipGit?: boolean;
  }): Promise<HotUpdateBackendResult> {
    return runWithRuntimeTransition(
      { kind: "runtime-update", overlayMode: "when-offline", timeoutMs: 0 },
      () => invokeCommand("hot_update_backend", { input }),
    );
  },

  // Track B UI hot update (custom `hermesui:` scheme). The kernel is never
  // restarted — after a successful install/rollback the Rust side emits
  // `ui-update-ready` and reloads the main window itself.
  async uiCheckUpdate(): Promise<UiUpdateCheckResult> {
    return invokeCommand("ui_check_update");
  },

  async uiInstallUpdate(): Promise<UiInstallUpdateResult> {
    const result = await invokeCommand<UiInstallUpdateResult>("ui_install_update");
    // Reload only after IPC is acknowledged. Reloading inside the Rust command
    // aborts its response and Tauri replays the mutation via postMessage.
    if (result.ok) window.setTimeout(() => window.location.reload(), 0);
    return result;
  },

  async uiRollback(): Promise<UiInstallUpdateResult> {
    const result = await invokeCommand<UiInstallUpdateResult>("ui_rollback");
    // Reload only after IPC is acknowledged. Reloading inside the Rust command
    // aborts its response and Tauri replays the mutation via postMessage.
    if (result.ok) window.setTimeout(() => window.location.reload(), 0);
    return result;
  },

  onNotificationActivated(
    handler: (payload: import("@/lib/runtime").NotificationActivationPayload) => void,
  ): () => void {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<import("@/lib/runtime").NotificationActivationPayload>(
          "desktop-notification-activated",
          (event) => handler(event.payload),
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

  onUiUpdateReady(handler: (payload: UiUpdateReadyPayload) => void): () => void {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<UiUpdateReadyPayload>("ui-update-ready", (event) => {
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

  onHotUpdateProgress(handler: (payload: HotUpdateProgressPayload) => void): () => void {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<HotUpdateProgressPayload>("hot-update-progress", (event) => {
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

  onAppUpdateProgress(handler: (payload: AppUpdateProgressPayload) => void): () => void {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<AppUpdateProgressPayload>("app-update-progress", (event) => {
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

  getRuntimeConfig() {
    return window.__HERMES_RUNTIME__;
  },

  fetchRuntimeConfig() {
    return invokeCommand<Partial<NonNullable<Window["__HERMES_RUNTIME__"]>>>("get_runtime_config");
  },

  async refreshGatewayUrl(): Promise<{ gatewayUrl: string; sessionToken?: string }> {
    return refreshGatewayUrlWithTransition();
  },

  async getRuntimeInfo(): Promise<RuntimeInfo> {
    return invokeCommand("runtime_info");
  },

  async checkRuntimeUpdate(): Promise<RuntimeUpdateCheckResult> {
    return invokeCommand("runtime_check_update");
  },

  async installRuntimeUpdate(): Promise<RuntimeInstallUpdateResult> {
    return runWithRuntimeTransition(
      { kind: "runtime-update", overlayMode: "when-offline", timeoutMs: 0 },
      () => invokeCommand("runtime_install_update"),
    );
  },

  async rollbackRuntime(): Promise<RuntimeInstallUpdateResult> {
    return runWithRuntimeTransition(
      { kind: "runtime-update", overlayMode: "when-offline", timeoutMs: 0 },
      () => invokeCommand("runtime_rollback"),
    );
  },

  async exportProfileBackup(): Promise<BackupExportResult> {
    const inv = await ensureInvoke();
    return inv("backup_export_profile");
  },

  async importProfileBackup(input?: BackupImportInput): Promise<BackupImportResult> {
    return importProfileBackupWithTransition(input);
  },

  async switchProfile(input: SwitchProfileInput): Promise<SwitchProfileResult> {
    return invokeCommand<SwitchProfileResult>("switch_profile", { input });
  },

  async getConnectionConfig(): Promise<ConnectionConfigView> {
    return invokeCommand("get_connection_config");
  },

  async saveConnectionConfig(input: ConnectionConfigInput): Promise<ConnectionConfigView> {
    return invokeCommand("save_connection_config", { input });
  },

  async applyConnectionConfig(input: ConnectionConfigInput): Promise<ApplyConnectionResult> {
    await flushUiStore();
    // Stop the old socket before native IPC changes the HTTP/WS destination.
    // Otherwise its reconnect can resume an old session on the new backend
    // during the short interval before the caller reloads the renderer.
    closeExistingGateway();
    try {
      const result = await invokeCommand<ApplyConnectionResult>("apply_connection_config", { input });
      if (result.ok) {
        resetRememberedChatPaths();
      } else {
        forceExistingGatewayReconnect("connection-switch-failed");
      }
      return result;
    } catch (error) {
      forceExistingGatewayReconnect("connection-switch-failed");
      throw error;
    }
  },

  async testConnectionConfig(input: ConnectionConfigInput): Promise<TestConnectionResult> {
    return invokeCommand("test_connection_config", { input });
  },

  async getDesktopControlState(): Promise<RuntimeControlResult> {
    return invokeCommand("get_desktop_control_state");
  },

  async setGuideState(guideState: GuideState): Promise<RuntimeControlResult> {
    return invokeCommand("set_guide_state", { input: { guideState } });
  },

  async installManagedRuntime(): Promise<RuntimeControlResult> {
    return invokeCommand("managed_runtime_install");
  },

  async startManagedRuntime(): Promise<RuntimeControlResult> {
    const recovering = window.__HERMES_RUNTIME__?.backendRecoveryReason === "managed-backend-unreachable";
    if (recovering) {
      // A dead Dashboard can still have a native handle. Clear it before
      // starting, otherwise managed_runtime_start may reuse the stale handle.
      const stopped = await invokeCommand<RuntimeControlResult>("managed_runtime_stop");
      if (!stopped.ok) return stopped;
    }
    const result = await invokeCommand<RuntimeControlResult>("managed_runtime_start");
    if (recovering && result.ok && result.backendReady) await tauriBridge.refreshGatewayUrl();
    return result;
  },

  async stopManagedRuntime(): Promise<RuntimeControlResult> {
    return invokeCommand("managed_runtime_stop");
  },

  async restartManagedRuntime(): Promise<RuntimeControlResult> {
    const result = await invokeCommand<RuntimeControlResult>("managed_runtime_restart");
    if (result.ok && result.backendReady) await tauriBridge.refreshGatewayUrl();
    return result;
  },

  async uninstallManagedRuntime(): Promise<RuntimeControlResult> {
    return invokeCommand("managed_runtime_uninstall");
  },

  async reinstallManagedRuntime(): Promise<RuntimeControlResult> {
    return runWithRuntimeTransition(
      { kind: "kernel-restart", overlayMode: "when-offline", timeoutMs: 0 },
      () => invokeCommand("managed_runtime_reinstall"),
    );
  },

  async probeConnectionConfig(remoteUrl: string): Promise<ProbeConnectionResult> {
    return invokeCommand("probe_connection_config", { remoteUrl });
  },

  async connectionOauthLogin(remoteUrl: string): Promise<OauthLoginResult> {
    return invokeCommand("connection_oauth_login", { input: { remoteUrl } });
  },

  async connectionPasswordLogin(input: {
    remoteUrl: string;
    provider: string;
    username: string;
    password: string;
  }): Promise<OauthLoginResult> {
    return invokeCommand("connection_password_login", { input });
  },

  async connectionAuthMe(remoteUrl: string): Promise<OauthLoginResult> {
    return invokeCommand("connection_auth_me", { input: { remoteUrl } });
  },

  async connectionOauthLogout(remoteUrl: string): Promise<void> {
    return invokeCommand("connection_oauth_logout", { input: { remoteUrl } });
  },


  async scanConfigMigration(input?: ConfigMigrationScanInput): Promise<ConfigMigrationScanResult> {
    return invokeCommand("config_migration_scan", { input: input ?? null });
  },

  async importConfigMigration(input: ConfigMigrationImportInput): Promise<ConfigMigrationImportResult> {
    return importConfigMigrationWithTransition(input);
  },

  async getYoloMode(): Promise<YoloModeStatus> {
    return invokeCommand("get_yolo_mode");
  },

  async setYoloMode(input: SetYoloModeInput): Promise<SetYoloModeResult> {
    return setYoloModeWithTransition(input);
  },

  async imOnboardingState(input: ImOnboardingStateInput): Promise<ImOnboardingStateResult> {
    return invokeCommand("im_onboarding_state", { input });
  },

  async imOnboardingBegin(input: ImOnboardingBeginInput): Promise<ImOnboardingBeginResult> {
    return invokeCommand("im_onboarding_begin", { input });
  },

  async imOnboardingPoll(input: ImOnboardingPollInput): Promise<ImOnboardingPollResult> {
    return invokeCommand("im_onboarding_poll", { input });
  },

  async imOnboardingApply(input: ImOnboardingApplyInput): Promise<ImOnboardingApplyResult> {
    return invokeCommand("im_onboarding_apply", { input });
  },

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

  async uiStoreGetTurnStats(input: { sessionId: string }): Promise<UiTurnStats[]> {
    return invokeCommand("ui_store_get_turn_stats", { input });
  },

  async uiStoreGetTurnStatsWindow(input: { sinceMs?: number; limit?: number }): Promise<UiTurnStats[]> {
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

  async readFileDataUrl(path: string): Promise<string> {
    return invokeCommand("read_file_data_url", { input: { path } });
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

  async watchPreviewFile(input: { path: string }): Promise<WatchPreviewFileResult> {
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

async function waitForBootstrap(
  initialMessage: string,
  readConfig: () => Promise<{ apiBaseUrl?: string }>,
  readRuntimeInfo: () => Promise<{ lastError?: string }>,
): Promise<{ failed: boolean; message: string }> {
  const { listen } = await import("@tauri-apps/api/event");

  return new Promise((resolve) => {
    let overlay: ReturnType<typeof showBootstrapOverlay> | null = null;
    let unlisten: (() => void) | null = null;
    let interval: number | null = null;
    let showTimer: number | null = null;
    let settled = false;
    let lastPhase = "starting";
    let lastMessage = initialMessage;

    const ensureOverlay = () => {
      if (!overlay) {
        overlay = showBootstrapOverlay(lastMessage || initialMessage);
        overlay.update(lastPhase, lastMessage || initialMessage);
      }
      return overlay;
    };

    showTimer = window.setTimeout(() => {
      if (!settled) ensureOverlay();
    }, 1200);

    const finish = (result: { failed: boolean; message: string }) => {
      if (settled) return;
      settled = true;
      safeUnlisten(unlisten);
      if (interval !== null) window.clearInterval(interval);
      if (showTimer !== null) window.clearTimeout(showTimer);
      if (!result.failed) overlay?.dismiss();
      resolve(result);
    };

    const checkReady = () => {
      void readConfig()
        .then((cfg) => {
          if (cfg.apiBaseUrl) finish({ failed: false, message: "" });
        })
        .catch(() => {});
      void readRuntimeInfo()
        .then((info) => {
          if (info.lastError) {
            lastPhase = "error";
            lastMessage = info.lastError;
            ensureOverlay().update("error", info.lastError);
            finish({ failed: true, message: info.lastError });
          }
        })
        .catch(() => {});
    };

    const startPolling = () => {
      if (settled || interval !== null) return;
      checkReady();
      interval = window.setInterval(checkReady, 500);
    };

    listen<{ phase: string; message: string }>("runtime-status", (event) => {
      const { phase, message } = event.payload;
      lastPhase = phase;
      if (message) lastMessage = message;
      overlay?.update(phase, message);
      if (phase === "ready") {
        finish({ failed: false, message: "" });
      } else if (phase === "error") {
        // Error paths should be visible immediately even if the normal slow-start
        // threshold has not elapsed yet.
        ensureOverlay().update("error", message);
        finish({ failed: true, message });
      }
    }).then(
      (fn) => {
        if (settled) {
          safeUnlisten(fn);
          return;
        }
        unlisten = fn;
        startPolling();
      },
      () => {
        // Even if event listener registration fails, keep polling so startup
        // never stalls indefinitely before React mounts.
        startPolling();
      },
    );
  });
}

// Developer mode ships enabled in release builds (the `devtools` Cargo feature),
// so the WebView inspector can be opened at runtime. Bind it to the keyboard
// shortcuts every browser already uses so users can pop devtools without a menu:
//   - F12                        (all platforms)
//   - Cmd + Option + I  on macOS
//   - Ctrl + Shift + I  on Windows / Linux
// The matching hint lives on the About page (web/src/routes/settings.tsx).
function isDevtoolsShortcut(event: KeyboardEvent): boolean {
  if (event.key === "F12") return true;
  if (event.key.toLowerCase() !== "i") return false;
  const macCombo = event.metaKey && event.altKey;
  const winCombo = event.ctrlKey && event.shiftKey;
  return macCombo || winCombo;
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

export async function installTauriBridge(): Promise<void> {
  // Install before any React component mounts a Tauri event listener, so the
  // StrictMode mount→unmount teardown race can't leak an unhandled rejection.
  installTauriRejectionGuard();
  registerEarlyTrayNavigateListener();

  let config = await invokeCommand<{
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
  }>("get_runtime_config");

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

  // First-run / managed dev: Rust spawned the install/start task and returned
  // immediately with empty state. Show the overlay and block here until the
  // `runtime-status` event reports `ready`, then refetch the config so we get
  // the populated apiBaseUrl/sessionToken. In Vite dev we still avoid writing
  // apiBaseUrl into window.__HERMES_RUNTIME__ later, but waiting here prevents
  // the React app from racing the managed dashboard startup.
  if (shouldWaitForManagedRuntimeConfig(config)) {
    const result = await waitForBootstrap(
      "正在唤醒 Hermes…",
      () => invokeCommand("get_runtime_config"),
      () => invokeCommand("runtime_info"),
    );
    if (result.failed) {
      // Leave the overlay up — the user needs to see the message
      // and decide what to do (close and reopen, fix env vars, etc).
      // Throwing here would surface in the React error boundary, but
      // we never mounted React; the overlay IS the UI right now.
      throw new Error(`内置内核启动失败：${result.message}`);
    }
    config = await invokeCommand("get_runtime_config");
  }

  // Mount the bridge before the version gate so that a mismatch can use the
  // native fatal-error dialog via hermesDesktop.fatalErrorAndExit. The bridge
  // is fully functional through Tauri invoke; window.__HERMES_RUNTIME__ is set
  // after the version check so the platform guard still sees the Tauri context.
  (window as any).hermesDesktop = tauriBridge;

  // Reset any stale version check state, then verify before we let the React
  // app run against this backend. Managed runtime failures remain fatal;
  // external connection failures mount the recovery UI. Pass apiBaseUrl
  // explicitly because window.__HERMES_RUNTIME__ is not populated yet.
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
  if (managedRuntimeIntentionallyOffline) {
    deferBackendVersionCheckForOfflineRuntime();
    backendRecoveryReason = "managed-runtime-offline";
  } else {
    const versionState = await verifyBackendVersion(config.apiBaseUrl, { connectionMode, startup: true });
    if (versionState.kind === "deferred") {
      backendRecoveryReason = versionState.reason;
      backendRecoveryDetail = versionState.detail;
    } else if (versionState.kind !== "ok") {
      assertCompatible();
      throw new Error("桌面端初始化时版本校验失败");
    }
  }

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
    portable: config.portable ?? false,
    nativeGateway: config.nativeGateway ?? false,
    backendReady: backendRecoveryReason
      ? false
      : config.backendReady ?? Boolean(config.apiBaseUrl),
    backendRestarting: config.backendRestarting === true,
    backendRecoveryReason,
    backendRecoveryDetail,
    guideState: config.guideState ?? "completed",
    managedRuntimeDesiredState: config.managedRuntimeDesiredState ?? "running",
    managedRuntimeLifecycleState: config.managedRuntimeLifecycleState ?? "running",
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
