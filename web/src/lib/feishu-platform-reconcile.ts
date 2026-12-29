import type {
  ImPlatform,
  ImRedactedValue,
  MessagingPlatformInfo,
  MessagingPlatformTestResponse,
  StatusResponse,
} from "@hermes/protocol";

export function feishuCredentialsConfigured(
  platform: Pick<MessagingPlatformInfo, "configured"> | null | undefined,
  configured: Record<string, ImRedactedValue>,
): boolean | undefined {
  if (platform) return platform.configured;
  if (configured.FEISHU_APP_ID?.isSet && configured.FEISHU_APP_SECRET?.isSet) return true;
  return undefined;
}

function isKnownDefaultProfile(profile?: string | null): boolean {
  return typeof profile === "string" && profile.trim() === "default";
}

function parseTimestampMs(value?: string | null): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function isLiveFeishuConnectedOnDefaultProfile(input: {
  platform: ImPlatform;
  currentProfile?: string | null;
  statusData?: StatusResponse;
  platformInfo?: MessagingPlatformInfo | null;
  testResult?: MessagingPlatformTestResponse | null;
}): boolean {
  if (input.platform !== "feishu") return false;
  // Require positive evidence that the active profile is explicitly "default".
  // Unknown profiles (e.g. Remote/Webapp before or without desktop state) stay conservative.
  if (!isKnownDefaultProfile(input.currentProfile)) return false;
  if (input.statusData?.gateway_running !== true) return false;
  if (input.platformInfo?.gateway_running === false) return false;

  const gatewayState = input.statusData.gateway_state?.trim().toLowerCase();
  if (gatewayState && gatewayState !== "running") return false;

  const statusPlatform = input.statusData.gateway_platforms?.feishu as
    | (Record<string, unknown> & { state?: string | null; updated_at?: string | null })
    | undefined;
  if (statusPlatform?.state !== "connected") return false;

  // Reject stale records left by an earlier gateway process when writer_pid contradicts gateway_pid.
  const writerPid = statusPlatform.writer_pid;
  if (
    typeof writerPid === "number" &&
    typeof input.statusData.gateway_pid === "number" &&
    writerPid !== input.statusData.gateway_pid
  ) {
    return false;
  }

  // Respect explicit disable signals (relay takeover, explicit flag, test verdict, or explicit error).
  const rawPlatform = input.platformInfo as (MessagingPlatformInfo & {
    disabled_by_relay?: boolean;
    explicitly_disabled?: boolean;
  }) | null | undefined;
  if (rawPlatform?.disabled_by_relay === true || rawPlatform?.explicitly_disabled === true) {
    return false;
  }
  if (rawPlatform?.error_code || rawPlatform?.error_message) {
    return false;
  }
  if (input.testResult?.state === "disabled") {
    return false;
  }

  // Require positive evidence before overriding `disabled` with `connected`:
  // 1) /api/status carries a strictly newer `connected` timestamp than platformInfo's `updated_at`, OR
  // 2) Positive missing-catalog-discovery evidence from legacy cn.16 (`env_vars` empty,
  //    `configured === false`, no platform `updated_at`, while /api/status has a live timestamped `connected`).
  // Equal timestamps or missing-timestamp conflicts on a discovered row stay conservative (`disabled`)
  // because an explicit disable with credentials intact produces matching timestamps on Core.
  const platformUpdatedAt = parseTimestampMs(rawPlatform?.updated_at);
  const statusUpdatedAt = parseTimestampMs(statusPlatform.updated_at);
  const hasStrictlyNewerStatus =
    platformUpdatedAt !== null && statusUpdatedAt !== null && statusUpdatedAt > platformUpdatedAt;
  const hasMissingCatalogDiscoveryEvidence =
    (rawPlatform?.env_vars ?? []).length === 0 &&
    rawPlatform?.configured === false &&
    platformUpdatedAt === null &&
    statusUpdatedAt !== null;
  if (!hasStrictlyNewerStatus && !hasMissingCatalogDiscoveryEvidence) {
    return false;
  }

  // When the Feishu plugin WAS discovered in the catalog (exposes required env_vars)
  // and reports `configured: false` with every required credential unset, credentials
  // were genuinely cleared/unconfigured rather than hitting cn.16's undiscovered-plugin bug.
  const requiredVars = (rawPlatform?.env_vars ?? []).filter((item) => item.required);
  if (
    rawPlatform?.configured === false &&
    requiredVars.length > 0 &&
    requiredVars.every((item) => item.is_set === false)
  ) {
    return false;
  }

  return true;
}

/**
 * Desktop `#471` guard for legacy Core `cn.16`: when the default profile's gateway is live and
 * reports `feishu: connected`, preserve online status instead of overwriting it with `disabled`
 * from an unscoped `/api/messaging/platforms` payload whose plugin catalog had not loaded yet.
 * Never fakes online state when the gateway is stopped, explicitly disabled, on a non-default
 * or unknown profile, holding a stale predecessor PID record, or contradicted by a newer disabled row.
 */
export function reconcileFeishuPlatformInfo(input: {
  platform: ImPlatform;
  currentProfile?: string | null;
  statusData?: StatusResponse;
  platformInfo?: MessagingPlatformInfo | null;
  testResult?: MessagingPlatformTestResponse | null;
}): MessagingPlatformInfo | null | undefined {
  if (
    input.platformInfo?.state === "disabled" &&
    isLiveFeishuConnectedOnDefaultProfile(input)
  ) {
    return {
      ...input.platformInfo,
      enabled: true,
      configured: true,
      state: "connected",
    };
  }
  return input.platformInfo;
}
