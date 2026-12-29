import type { ImRedactedValue, MessagingPlatformInfo } from "@hermes/protocol";
import { isWriteFenceValid, type HomeChannelWriteFence } from "@/lib/write-fence";

const WINDOWS_RESERVED_DEVICE_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/;
const INVALID_FILENAME_CHAR_RE = /[<>:"/\\|?*]/;
const CONTROL_CHAR_RE = /\p{Cc}/u;

export function unquoteDotenvLike(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/**
 * Mirrors Rust `im_onboarding::validate_path_segment` (`src/commands/im_onboarding.rs:2077-2104`)
 * so invalid Weixin account IDs are rejected before any platform pause, Home delete, or Rust write.
 */
export function validateWeixinAccountId(raw: string): string | null {
  const trimmed = unquoteDotenvLike(raw);
  if (!trimmed) return "微信接入账号（WEIXIN_ACCOUNT_ID）不能为空。";
  const stem = (trimmed.split(".")[0] ?? "").trimEnd().toUpperCase();
  if (
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    INVALID_FILENAME_CHAR_RE.test(trimmed) ||
    CONTROL_CHAR_RE.test(trimmed) ||
    WINDOWS_RESERVED_DEVICE_RE.test(stem)
  ) {
    return "WEIXIN_ACCOUNT_ID 不能包含路径分隔符、控制字符、非法文件名字符或 Windows 保留设备名。";
  }
  return null;
}

export function validateWeixinManualCredentials(accountId: string, token: string): string | null {
  const idError = validateWeixinAccountId(accountId);
  if (idError) return idError;
  const trimmedToken = unquoteDotenvLike(token);
  if (!trimmedToken) {
    return "微信接入口令（WEIXIN_TOKEN）不能为空。";
  }
  if (/[\r\n\0]/.test(trimmedToken)) {
    return "微信接入口令不能包含换行或控制字符。";
  }
  return null;
}

export function buildWeixinSettingsPatch(input: {
  useSaved: boolean;
  dmPolicy: "allowlist" | "pairing" | "open";
  baseUrl: string;
  baseUrlEdited: boolean;
  cdnBaseUrl: string;
  cdnBaseUrlEdited: boolean;
  keepSavedAllowlist: boolean;
  useScannedUserId: boolean;
  scannedUserIdToken: string;
  allowedUsers: string[];
  homeChannel: string;
}): Record<string, string> {
  const patch: Record<string, string> = {
    WEIXIN_DM_POLICY: input.dmPolicy,
    WEIXIN_ALLOW_ALL_USERS: input.dmPolicy === "open" ? "true" : "false",
    WEIXIN_GROUP_POLICY: "disabled",
    WEIXIN_GROUP_ALLOWED_USERS: "",
  };
  if (!input.useSaved || input.baseUrlEdited) {
    const trimmedBaseUrl = input.baseUrl.trim().replace(/\/$/, "");
    if (trimmedBaseUrl) patch.WEIXIN_BASE_URL = trimmedBaseUrl;
  }
  if (!input.useSaved || input.cdnBaseUrlEdited) {
    const trimmedCdnBaseUrl = input.cdnBaseUrl.trim().replace(/\/$/, "");
    if (trimmedCdnBaseUrl) patch.WEIXIN_CDN_BASE_URL = trimmedCdnBaseUrl;
  }
  if (input.dmPolicy === "allowlist") {
    if (!input.keepSavedAllowlist) {
      const seen = new Set<string>();
      const deduped: string[] = [];
      for (const item of [
        ...(input.useScannedUserId ? [input.scannedUserIdToken] : []),
        ...input.allowedUsers,
      ]) {
        const value = item.trim();
        if (!value || seen.has(value)) continue;
        seen.add(value);
        deduped.push(value);
      }
      patch.WEIXIN_ALLOWED_USERS = deduped.join(",");
    }
  } else {
    patch.WEIXIN_ALLOWED_USERS = "";
  }
  // Never rewrite WEIXIN_HOME_CHANNEL from the scanned user ID; only forward an explicit
  // manual override so clearing Home via <HomeChannelCard /> stays clear on subsequent saves.
  if (input.homeChannel.trim()) {
    patch.WEIXIN_HOME_CHANNEL = input.homeChannel.trim();
  }
  return patch;
}

/** Matches Rust `im_onboarding::redacted` 4-byte SHA-256 fingerprint prefix (`sha256:xxxxxxxx`). */
export async function canonicalShortFingerprint(raw: string): Promise<string | null> {
  const value = unquoteDotenvLike(raw);
  if (!value || typeof globalThis.crypto?.subtle?.digest !== "function") return null;
  try {
    const buf = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    const hex = Array.from(new Uint8Array(buf).slice(0, 4))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
    return `sha256:${hex}`;
  } catch {
    return null;
  }
}

export interface WeixinReplacementPlan {
  hadSavedAccount: boolean;
  switchedBot: boolean;
  confirmedNoPriorHome: boolean;
  needsHomeClear: boolean;
  wasEnabled: boolean;
  shouldPauseBeforeApply: boolean;
}

export function resolveWeixinReplacementPlan(input: {
  isNewCredentialSave: boolean;
  useManualCredentials: boolean;
  configured: Record<string, ImRedactedValue>;
  platformInfo?: MessagingPlatformInfo | null;
  platformInfoAvailable: boolean;
  incomingFingerprint: string | null;
  qrAccountRedacted: string | null;
  hasPendingHomeClearRecovery?: boolean;
}): WeixinReplacementPlan {
  const hadSavedAccount = Boolean(input.configured.WEIXIN_ACCOUNT_ID?.isSet);
  const previousFingerprint = input.configured.WEIXIN_ACCOUNT_ID?.fingerprint ?? null;
  const previousRedacted = input.configured.WEIXIN_ACCOUNT_ID?.redactedValue ?? null;

  // Conservative identity proof: only skip bot-switch handling when we can positively prove
  // the new account ID matches the previously saved canonical ID. If Web Crypto is unavailable
  // (incomingFingerprint === null for manual input), conservatively treat as a replacement.
  let provenSameBot = false;
  if (input.isNewCredentialSave && hadSavedAccount) {
    if (previousFingerprint && input.incomingFingerprint) {
      provenSameBot = input.incomingFingerprint === previousFingerprint;
    } else if (
      !input.useManualCredentials &&
      !previousFingerprint &&
      previousRedacted &&
      input.qrAccountRedacted
    ) {
      provenSameBot = input.qrAccountRedacted === previousRedacted;
    }
  }

  const switchedBot = input.isNewCredentialSave && hadSavedAccount && !provenSameBot;
  const hasKnownPriorHome = Boolean(
    input.platformInfo?.home_channel?.chat_id || input.configured.WEIXIN_HOME_CHANNEL?.isSet,
  );
  const confirmedNoPriorHome =
    input.platformInfoAvailable &&
    !input.platformInfo?.home_channel?.chat_id &&
    !input.configured.WEIXIN_HOME_CHANNEL?.isSet;

  // Clear prior Home when:
  // 1) replacing a bot (unless platform catalog confirmed no prior Home),
  // 2) reconnecting after a cn.16 disconnect that left a residual YAML Home behind, or
  // 3) re-saving credentials while an unresolved Home-clear recovery is still pending.
  const needsHomeClear =
    (switchedBot && !confirmedNoPriorHome) ||
    (input.isNewCredentialSave && !hadSavedAccount && hasKnownPriorHome) ||
    (input.isNewCredentialSave && Boolean(input.hasPendingHomeClearRecovery) && !confirmedNoPriorHome);

  // If platformInfo is unavailable, conservatively assume platform may be enabled.
  const wasEnabled = input.platformInfo?.enabled !== false;
  const shouldPauseBeforeApply = needsHomeClear && wasEnabled;

  return {
    hadSavedAccount,
    switchedBot,
    confirmedNoPriorHome,
    needsHomeClear,
    wasEnabled,
    shouldPauseBeforeApply,
  };
}

export interface WeixinRetryOwnership {
  profile: string;
  hermesHome?: string;
  accountFingerprint: string | null;
  previousAccountFingerprint: string | null;
  accountSynced: boolean;
  fence: HomeChannelWriteFence;
}

export interface WeixinHomeClearRecovery extends WeixinRetryOwnership {
  message: string;
  unsupported: boolean;
}

export interface WeixinEnableRetryState extends WeixinRetryOwnership {
  message: string;
}

export function isWeixinRetryStillOwned(
  retry: WeixinRetryOwnership,
  observedHome: string | undefined,
  currentAccountFingerprint: string | null | undefined,
): boolean {
  if (!isWriteFenceValid(retry.fence)) return false;
  if (retry.hermesHome && observedHome && observedHome !== retry.hermesHome) return false;
  if (retry.accountFingerprint && currentAccountFingerprint) {
    if (retry.accountSynced && currentAccountFingerprint !== retry.accountFingerprint) {
      return false;
    }
    if (
      !retry.accountSynced &&
      currentAccountFingerprint !== retry.accountFingerprint &&
      currentAccountFingerprint !== retry.previousAccountFingerprint
    ) {
      return false;
    }
  }
  return true;
}
