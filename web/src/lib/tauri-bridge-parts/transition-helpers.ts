import type {
  BackupImportResult,
  ConfigMigrationImportInput,
  ConfigMigrationImportResult,
  SetYoloModeInput,
  SetYoloModeResult,
  SwitchProfileInput,
  SwitchProfileResult,
} from "@hermes/protocol";
import {
  applyRuntimeConfigUpdate,
  runWithRuntimeTransition,
} from "../runtime-transition";
import { assertCompatible, verifyBackendVersion } from "../version-check";
import { ensureInvoke, invokeCommand } from "./ipc-helpers";

export async function refreshGatewayUrlWithTransition(options?: {
  settleTransition?: boolean;
}): Promise<{ gatewayUrl: string; sessionToken?: string }> {
  const result = await invokeCommand<{ gatewayUrl: string; sessionToken?: string }>("refresh_gateway_url");
  const config = await invokeCommand<Partial<NonNullable<Window["__HERMES_RUNTIME__"]>>>("get_runtime_config");
  if (window.__HERMES_RUNTIME__) {
    const active = window.__HERMES_RUNTIME__;
    if (active.backendRecoveryReason === "managed-backend-unreachable" && config.backendReady) {
      // The native snapshot may still say ready after a child exits. Only
      // expose the workspace after probing the current process and version.
      const checked = await verifyBackendVersion(config.apiBaseUrl, {
        connectionMode: "managed",
        expectedVersion: config.kernelVersion ?? active.kernelVersion,
      });
      if (checked.kind !== "ok") assertCompatible();
      active.backendRecoveryReason = undefined;
    }
    applyRuntimeConfigUpdate(active, config, options);
    window.dispatchEvent(new Event("hermes-runtime-changed"));
  }
  return result;
}

export async function switchProfileWithTransition(
  input: SwitchProfileInput,
): Promise<SwitchProfileResult> {
  return runWithRuntimeTransition(
    { kind: "profile-switch", targetName: input.name, overlayMode: "always" },
    async () => {
      try {
        const result = await invokeCommand<SwitchProfileResult>("switch_profile", { input });
        if (window.__HERMES_RUNTIME__) {
          window.__HERMES_RUNTIME__.backendRecoveryDetail =
            !result.ok && !result.recoveredPreviousProfile ? result.error : undefined;
        }
        // Refresh the final snapshot before lifting the transition guard so App
        // sees the settled readiness (online on success/recovery, offline on Down).
        await refreshGatewayUrlWithTransition({ settleTransition: true });
        return result;
      } catch (error) {
        if (window.__HERMES_RUNTIME__) {
          window.__HERMES_RUNTIME__.backendRecoveryDetail =
            error instanceof Error ? error.message : String(error);
        }
        await refreshGatewayUrlWithTransition({ settleTransition: true }).catch(() => {});
        throw error;
      }
    },
  );
}

export async function importProfileBackupWithTransition(): Promise<BackupImportResult> {
  return runWithRuntimeTransition(
    { kind: "backup-import", overlayMode: "when-offline", timeoutMs: 0 },
    async () => {
      const inv = await ensureInvoke();
      const result = await inv<BackupImportResult>("backup_import_profile");
      if (result.ok || result.recoveredPreviousProfile) {
        await refreshGatewayUrlWithTransition({ settleTransition: true }).catch((error) => {
          console.warn("Failed to refresh the connection after backup import", error);
        });
      }
      return result;
    },
  );
}

export async function importConfigMigrationWithTransition(
  input: ConfigMigrationImportInput,
): Promise<ConfigMigrationImportResult> {
  return runWithRuntimeTransition(
    {
      kind: "config-migration",
      targetName: input.recommendedTargetProfile,
      overlayMode: "when-offline",
      timeoutMs: 0,
    },
    async () => {
      const result = await invokeCommand<ConfigMigrationImportResult>("config_migration_import", { input });
      if (result.ok) {
        await refreshGatewayUrlWithTransition({ settleTransition: true }).catch(() => {});
      }
      return result;
    },
  );
}

export async function setYoloModeWithTransition(
  input: SetYoloModeInput,
): Promise<SetYoloModeResult> {
  return runWithRuntimeTransition(
    { kind: "yolo-toggle", overlayMode: "when-offline" },
    async () => {
      const result = await invokeCommand<SetYoloModeResult>("set_yolo_mode", { input });
      if (result.restarted || !result.ok) {
        await refreshGatewayUrlWithTransition({ settleTransition: true }).catch(() => {});
      }
      return result;
    },
  );
}
