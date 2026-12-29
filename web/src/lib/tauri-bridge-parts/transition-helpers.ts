import type {
  BackupImportInput,
  BackupImportResult,
  ConfigMigrationImportInput,
  ConfigMigrationImportResult,
  SetYoloModeInput,
  SetYoloModeResult,
} from "@hermes/protocol";
import {
  applyRuntimeConfigUpdate,
  isProfileGenerationSupersededByLock,
  runWithRuntimeTransition,
} from "../runtime-transition";
import { queryClient } from "../query-client";
import { getProfileSwitchGeneration, isCurrentProfileGeneration } from "../session-profile";
import {
  attachProfileReconciliationLockToken,
  beginProfileReconciliationLock,
} from "../ui-store";
import { assertCompatible, verifyBackendVersion } from "../version-check";
import { ensureInvoke, invokeCommand } from "./ipc-helpers";

export async function refreshGatewayUrlWithTransition(options?: {
  settleTransition?: boolean;
}): Promise<{ gatewayUrl: string; sessionToken?: string }> {
  const startSwitchGen = getProfileSwitchGeneration();
  const result = await invokeCommand<{ gatewayUrl: string; sessionToken?: string }>("refresh_gateway_url");
  const config = await invokeCommand<Partial<NonNullable<Window["__HERMES_RUNTIME__"]>>>("get_runtime_config");
  if (window.__HERMES_RUNTIME__) {
    const active = window.__HERMES_RUNTIME__;
    const staleByNativeGen =
      (typeof active.profileGeneration === "number" &&
        typeof config.profileGeneration === "number" &&
        config.profileGeneration < active.profileGeneration) ||
      isProfileGenerationSupersededByLock(config.profileGeneration);
    const staleBySwitchGen =
      !isCurrentProfileGeneration(startSwitchGen) &&
      typeof config.profileGeneration !== "number" &&
      Boolean(config.currentProfile && active.currentProfile && config.currentProfile !== active.currentProfile);
    if (staleByNativeGen || staleBySwitchGen) {
      return result;
    }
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
    const applied = applyRuntimeConfigUpdate(active, config, options);
    if (applied) {
      window.dispatchEvent(new Event("hermes-runtime-changed"));
    }
  }
  return result;
}

async function invokeBackupImport(input?: BackupImportInput): Promise<BackupImportResult> {
  const inv = await ensureInvoke();
  const result = input
    ? await inv<BackupImportResult>("backup_import_profile", { input })
    : await inv<BackupImportResult>("backup_import_profile");
  const committedRestore = Boolean(result.ok && !result.canceled && result.targetProfileName);
  const latestGen = window.__HERMES_RUNTIME__?.profileGeneration;
  const alreadyStale =
    (typeof latestGen === "number" &&
      typeof result.profileGeneration === "number" &&
      result.profileGeneration < latestGen) ||
    isProfileGenerationSupersededByLock(result.profileGeneration);
  if (committedRestore && !alreadyStale) {
    // Engage the reconciliation lock and invalidate Memory BEFORE awaiting
    // refresh_gateway_url / get_runtime_config so the departing profile cannot
    // be edited while bridge refresh IPC calls are in flight (R8 P1).
    const token = beginProfileReconciliationLock(
      result.profileGeneration,
      result.targetProfileName,
    );
    if (token !== null) {
      attachProfileReconciliationLockToken(result, token);
      void queryClient.invalidateQueries({ queryKey: ["memory"] });
    }
  }
  if (!result.softSwitched && (result.ok || result.recoveredPreviousProfile)) {
    if (!alreadyStale) {
      await refreshGatewayUrlWithTransition({ settleTransition: true }).catch((error) => {
        console.warn("Failed to refresh the connection after backup import", error);
      });
    }
  }
  return result;
}

export async function importProfileBackupWithTransition(
  input?: BackupImportInput,
): Promise<BackupImportResult> {
  if (window.__HERMES_RUNTIME__?.nativeGateway) {
    return invokeBackupImport(input);
  }
  return runWithRuntimeTransition(
    { kind: "backup-import", overlayMode: "when-offline", timeoutMs: 0 },
    () => invokeBackupImport(input),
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
