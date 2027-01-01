import { resetRememberedChatPaths } from "../chat-route-memory";
import { closeExistingGateway, forceExistingGatewayReconnect } from "../gateway-client";
import { flushUiStore } from "../ui-store";
import { runWithRuntimeTransition } from "../runtime-transition";
import {
  importConfigMigrationWithTransition,
  importProfileBackupWithTransition,
  refreshGatewayUrlWithTransition,
  setYoloModeWithTransition,
} from "./transition-helpers";

import { BUILD_COMMIT } from "../build-info";
import { ensureInvoke, invokeCommand, safeUnlisten } from "./ipc-helpers";
import type {
  ApplyConnectionResult,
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
  SeedProfileCuratedSkillsResult,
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

export const tauriRuntimeBridge = {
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

  async seedProfileCuratedSkills(
    profileName?: string | null,
  ): Promise<SeedProfileCuratedSkillsResult> {
    return invokeCommand<SeedProfileCuratedSkillsResult>("seed_profile_curated_skills", {
      profileName: profileName ?? null,
    });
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
    if (recovering && result.ok && result.backendReady) await refreshGatewayUrlWithTransition();
    return result;
  },

  async stopManagedRuntime(): Promise<RuntimeControlResult> {
    return invokeCommand("managed_runtime_stop");
  },

  async restartManagedRuntime(): Promise<RuntimeControlResult> {
    const result = await invokeCommand<RuntimeControlResult>("managed_runtime_restart");
    if (result.ok && result.backendReady) await refreshGatewayUrlWithTransition();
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
};
