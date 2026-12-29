import type { ImRedactedValue, MessagingPlatformInfo } from "@hermes/protocol";
import { normalizeExplicitProfile } from "@/lib/home-channel";
import { sha256HexPrefix4 } from "@/lib/sha256-fallback";
import { isWriteFenceValid, type HomeChannelWriteFence } from "@/lib/write-fence";

const WINDOWS_RESERVED_DEVICE_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/;
const INVALID_FILENAME_CHAR_RE = /[<>:"/\\|?*]/;
const CONTROL_CHAR_RE = /\p{Cc}/u;
const PENDING_CLEANUP_PREFIX = "hermes:weixin-pending-home-cleanup:v1";
const PENDING_RESTORE_PREFIX = "hermes:weixin-pending-restore-enable:v1";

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

/**
 * Matches Rust `im_onboarding::redacted` 4-byte SHA-256 fingerprint prefix (`sha256:xxxxxxxx`).
 * Uses Web Crypto when available and falls back to pure-TypeScript FIPS 180-4 SHA-256 so any
 * non-empty canonical account ID always produces an exact fingerprint (never `null`).
 */
export async function canonicalShortFingerprint(raw: string): Promise<string | null> {
  const value = unquoteDotenvLike(raw);
  if (!value) return null;
  const bytes = new TextEncoder().encode(value);
  if (typeof globalThis.crypto?.subtle?.digest === "function") {
    try {
      const buf = await globalThis.crypto.subtle.digest("SHA-256", bytes);
      const hex = Array.from(new Uint8Array(buf).slice(0, 4))
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
      return `sha256:${hex}`;
    } catch {
      // Fall through to deterministic pure-TypeScript SHA-256 fallback.
    }
  }
  return `sha256:${sha256HexPrefix4(bytes)}`;
}

/**
 * Computes a stable non-secret identity for the current Weixin Home destination, preserving
 * both `chat_id` and `thread_id` so topic-level changes are never treated as the same Home.
 */
export function extractWeixinHomeIdentity(input: {
  platformInfo?: MessagingPlatformInfo | null;
  channelHome?: { chat_id?: string | null; thread_id?: string | null } | null;
  configuredEnvHome?: ImRedactedValue | null;
}): string | null {
  const fromChannel = input.channelHome?.chat_id?.trim();
  if (fromChannel) {
    const tid = input.channelHome?.thread_id?.trim() ?? "";
    return `yaml:${fromChannel}::${tid}`;
  }
  const platHome = input.platformInfo?.home_channel as
    | { chat_id?: string | null; thread_id?: string | null }
    | null
    | undefined;
  const fromPlatform = platHome?.chat_id?.trim();
  if (fromPlatform) {
    const tid = typeof platHome?.thread_id === "string" ? platHome.thread_id.trim() : "";
    return `yaml:${fromPlatform}::${tid}`;
  }
  if (input.configuredEnvHome?.isSet) {
    return `env:${input.configuredEnvHome.fingerprint ?? input.configuredEnvHome.redactedValue ?? "set"}`;
  }
  return null;
}

export interface WeixinReplacementPlan {
  hadSavedAccount: boolean;
  provenSameBot: boolean;
  switchedBot: boolean;
  /** True when switching away from a prior account or when prior state/catalog is uncertain. */
  isAccountReplacement: boolean;
  confirmedNoPriorHome: boolean;
  needsHomeClear: boolean;
  /** True ONLY when fresh catalog read positively confirmed `enabled === true` before save. */
  wasExplicitlyEnabled: boolean;
  /**
   * Unconditionally true whenever `needsHomeClear` OR `isAccountReplacement` is true:
   *  - YAML blocks with only `home_channel` and no explicit `enabled` key implicitly activate on credential write;
   *  - Any account replacement must stay explicitly paused from publication until post-apply fresh verification confirms Home absence or cleanup.
   */
  shouldPauseBeforeApply: boolean;
}

export function resolveWeixinReplacementPlan(input: {
  isNewCredentialSave: boolean;
  useManualCredentials: boolean;
  configured: Record<string, ImRedactedValue>;
  platformInfo?: MessagingPlatformInfo | null;
  platformInfoAvailable: boolean;
  channelsHardFailed?: boolean;
  currentHomeIdentity?: string | null;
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
  const effectiveHomeIdentity =
    input.currentHomeIdentity !== undefined
      ? input.currentHomeIdentity
      : extractWeixinHomeIdentity({
          platformInfo: input.platformInfo,
          configuredEnvHome: input.configured.WEIXIN_HOME_CHANNEL,
        });
  // Require affirmative, healthy catalog + channels evidence that Home is absent before skipping cleanup.
  const confirmedNoPriorHome =
    input.platformInfoAvailable &&
    !input.channelsHardFailed &&
    effectiveHomeIdentity === null;

  const isAccountReplacement =
    switchedBot ||
    (input.isNewCredentialSave && !hadSavedAccount && !confirmedNoPriorHome);

  // Require Home cleanup on any new credential save unless we positively proved either:
  //  - no prior Home exists (`confirmedNoPriorHome`), OR
  //  - same bot is being re-saved with no unresolved prior cleanup pending.
  const needsHomeClear =
    input.isNewCredentialSave &&
    (!provenSameBot || Boolean(input.hasPendingHomeClearRecovery)) &&
    !confirmedNoPriorHome;

  const wasExplicitlyEnabled = input.platformInfoAvailable && input.platformInfo?.enabled === true;
  const shouldPauseBeforeApply = needsHomeClear || isAccountReplacement;

  return {
    hadSavedAccount,
    provenSameBot,
    switchedBot,
    isAccountReplacement,
    confirmedNoPriorHome,
    needsHomeClear,
    wasExplicitlyEnabled,
    shouldPauseBeforeApply,
  };
}

export interface PersistedWeixinPendingCleanup {
  version: 1;
  connectionScope: string;
  connectionMode: string;
  profile: string;
  hermesHome?: string;
  targetAccountFingerprint: string | null;
  previousAccountFingerprint: string | null;
  staleHomeIdentity: string | null;
  message: string;
  unsupported: boolean;
  updatedAt: number;
}

export function weixinPendingCleanupStorageKey(connectionScope: string, profile: string): string {
  return `${PENDING_CLEANUP_PREFIX}:${connectionScope}:${normalizeExplicitProfile(profile)}`;
}

export function loadWeixinPendingCleanup(
  connectionScope: string,
  profile: string,
): PersistedWeixinPendingCleanup | null {
  if (typeof window === "undefined" || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(weixinPendingCleanupStorageKey(connectionScope, profile));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedWeixinPendingCleanup> | null;
    if (
      !parsed ||
      parsed.version !== 1 ||
      typeof parsed.connectionScope !== "string" ||
      typeof parsed.profile !== "string" ||
      typeof parsed.message !== "string"
    ) {
      return null;
    }
    return {
      version: 1,
      connectionScope: parsed.connectionScope,
      connectionMode: typeof parsed.connectionMode === "string" ? parsed.connectionMode : "managed",
      profile: parsed.profile,
      hermesHome: typeof parsed.hermesHome === "string" ? parsed.hermesHome : undefined,
      targetAccountFingerprint:
        typeof parsed.targetAccountFingerprint === "string" ? parsed.targetAccountFingerprint : null,
      previousAccountFingerprint:
        typeof parsed.previousAccountFingerprint === "string" ? parsed.previousAccountFingerprint : null,
      staleHomeIdentity: typeof parsed.staleHomeIdentity === "string" ? parsed.staleHomeIdentity : null,
      message: parsed.message,
      unsupported: Boolean(parsed.unsupported),
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

export function saveWeixinPendingCleanup(record: PersistedWeixinPendingCleanup): boolean {
  if (typeof window === "undefined" || !window.localStorage) return false;
  try {
    window.localStorage.setItem(
      weixinPendingCleanupStorageKey(record.connectionScope, record.profile),
      JSON.stringify(record),
    );
    return true;
  } catch {
    return false;
  }
}

export function clearWeixinPendingCleanup(connectionScope: string, profile: string): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  try {
    window.localStorage.removeItem(weixinPendingCleanupStorageKey(connectionScope, profile));
  } catch {
    // Ignore storage removal errors.
  }
}

export type PersistedCleanupResolution =
  | { status: "active"; resolvedAccountFingerprint: string | null }
  | { status: "stale" }
  | { status: "ignore" };

/**
 * Evaluates a persisted unfinished replacement record against live disk/Core state after
 * navigation, remount, or restart. Never touches bearer tokens.
 */
export function evaluatePersistedWeixinCleanup(input: {
  record: PersistedWeixinPendingCleanup;
  connectionScope: string;
  connectionMode: string;
  profile: string;
  observedHome: string | undefined;
  currentAccountFingerprint: string | null;
  platformInfo?: MessagingPlatformInfo | null;
  platformInfoAvailable: boolean;
  currentHomeIdentity: string | null;
}): PersistedCleanupResolution {
  const { record } = input;
  if (record.connectionScope !== input.connectionScope) return { status: "ignore" };
  if (record.connectionMode !== input.connectionMode) return { status: "ignore" };
  if (normalizeExplicitProfile(record.profile) !== normalizeExplicitProfile(input.profile)) {
    return { status: "ignore" };
  }
  if (record.hermesHome && input.observedHome && record.hermesHome !== input.observedHome) {
    return { status: "stale" };
  }
  if (!input.currentAccountFingerprint) {
    // Account was removed or never persisted before crash/interrupt.
    return { status: "stale" };
  }
  if (record.targetAccountFingerprint) {
    if (input.currentAccountFingerprint !== record.targetAccountFingerprint) {
      return { status: "stale" };
    }
  } else if (input.currentAccountFingerprint === record.previousAccountFingerprint) {
    // Interruption occurred before Rust wrote a replacement account.
    return { status: "stale" };
  }
  // If a DIFFERENT non-null Home was later assigned, the stale predecessor Home is gone.
  if (
    record.staleHomeIdentity &&
    input.currentHomeIdentity &&
    input.currentHomeIdentity !== record.staleHomeIdentity
  ) {
    return { status: "stale" };
  }
  // If Home is confirmed cleared AND platform is already enabled, cleanup finished externally.
  if (
    input.platformInfoAvailable &&
    input.currentHomeIdentity === null &&
    input.platformInfo?.enabled === true
  ) {
    return { status: "stale" };
  }
  return {
    status: "active",
    resolvedAccountFingerprint: record.targetAccountFingerprint ?? input.currentAccountFingerprint,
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
  staleHomeIdentity: string | null;
  message: string;
  unsupported: boolean;
}

export interface WeixinEnableRetryState extends WeixinRetryOwnership {
  kind: "enable" | "restore";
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

export const DEFAULT_INTERRUPTED_CLEANUP_MESSAGE =
  "检测到上次更换微信机器人后尚未完成旧 Home 频道清理，为避免沿用旧接收者，新账号暂保持未启用状态。请点击重试清空旧 Home 并启用。";

export const DEFAULT_INTERRUPTED_RESTORE_MESSAGE =
  "上次更换微信机器人失败时已暂停原机器人，但未能完成恢复启用。请点击重试恢复启用。";

export interface PersistedWeixinPendingRestore {
  version: 1;
  connectionScope: string;
  connectionMode: string;
  profile: string;
  hermesHome?: string;
  accountFingerprint: string;
  message: string;
  updatedAt: number;
}

export function weixinPendingRestoreStorageKey(connectionScope: string, profile: string): string {
  return `${PENDING_RESTORE_PREFIX}:${connectionScope}:${normalizeExplicitProfile(profile)}`;
}

export function loadWeixinPendingRestore(
  connectionScope: string,
  profile: string,
): PersistedWeixinPendingRestore | null {
  if (typeof window === "undefined" || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(weixinPendingRestoreStorageKey(connectionScope, profile));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedWeixinPendingRestore> | null;
    if (
      !parsed ||
      parsed.version !== 1 ||
      typeof parsed.connectionScope !== "string" ||
      typeof parsed.profile !== "string" ||
      typeof parsed.accountFingerprint !== "string" ||
      typeof parsed.message !== "string"
    ) {
      return null;
    }
    return {
      version: 1,
      connectionScope: parsed.connectionScope,
      connectionMode: typeof parsed.connectionMode === "string" ? parsed.connectionMode : "managed",
      profile: parsed.profile,
      hermesHome: typeof parsed.hermesHome === "string" ? parsed.hermesHome : undefined,
      accountFingerprint: parsed.accountFingerprint,
      message: parsed.message,
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

export function saveWeixinPendingRestore(record: PersistedWeixinPendingRestore): boolean {
  if (typeof window === "undefined" || !window.localStorage) return false;
  try {
    window.localStorage.setItem(
      weixinPendingRestoreStorageKey(record.connectionScope, record.profile),
      JSON.stringify(record),
    );
    return true;
  } catch {
    return false;
  }
}

export function clearWeixinPendingRestore(connectionScope: string, profile: string): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  try {
    window.localStorage.removeItem(weixinPendingRestoreStorageKey(connectionScope, profile));
  } catch {
    // Ignore storage removal errors.
  }
}

export function evaluatePersistedWeixinRestore(input: {
  record: PersistedWeixinPendingRestore;
  connectionScope: string;
  connectionMode: string;
  profile: string;
  observedHome: string | undefined;
  currentAccountFingerprint: string | null;
  platformInfo?: MessagingPlatformInfo | null;
  platformInfoAvailable: boolean;
}): "active" | "stale" | "ignore" {
  const { record } = input;
  if (record.connectionScope !== input.connectionScope) return "ignore";
  if (record.connectionMode !== input.connectionMode) return "ignore";
  if (normalizeExplicitProfile(record.profile) !== normalizeExplicitProfile(input.profile)) {
    return "ignore";
  }
  if (record.hermesHome && input.observedHome && record.hermesHome !== input.observedHome) {
    return "stale";
  }
  if (!input.currentAccountFingerprint || input.currentAccountFingerprint !== record.accountFingerprint) {
    return "stale";
  }
  if (input.platformInfoAvailable && input.platformInfo?.enabled === true) {
    return "stale";
  }
  return "active";
}

export interface WeixinFreshVerificationView {
  state: {
    hermesHome?: string;
    configured: Record<string, ImRedactedValue>;
  } | null;
  platformOk: boolean;
  channelsHardFailed: boolean;
  homeIdentity: string | null;
  confirmedNoPriorHome: boolean;
}

export type WeixinClearHomeRetryDecision =
  | { action: "abort_stale"; reason: string }
  | { action: "abort_unverified"; message: string }
  | { action: "skip_delete_and_enable" }
  | { action: "delete_then_enable" };

export const UNKNOWN_ORIGINAL_HOME_MANUAL_VERIFY_MESSAGE =
  "换号时未能读取到旧机器人的原始 Home 频道，无法确认当前绑定的 Home 频道是旧机器人残留还是新机器人配置。为避免误删，未自动清空也未启用；请在下方 Home 频道卡片核对并手动清空后，再点击重试启用。";

export type ExistingCleanupResubmissionVerdict =
  | { kind: "none"; clearObsolete: boolean }
  | { kind: "block_unknown_home"; message: string }
  | { kind: "resume_cleanup"; staleHomeIdentity: string | null };

/**
 * Evaluates an unresolved recovery record when the user re-submits the SAME bot through Save.
 * Never short-circuits on in-memory warnings and never overwrites `staleHomeIdentity` with a new Home.
 */
export function evaluateExistingCleanupForResubmission(input: {
  record: {
    connectionScope: string;
    connectionMode: string;
    profile: string;
    hermesHome?: string;
    targetAccountFingerprint: string | null;
    previousAccountFingerprint: string | null;
    staleHomeIdentity: string | null;
  };
  connectionScope: string;
  connectionMode: string;
  profile: string;
  observedHome: string | undefined;
  currentAccountFingerprint: string | null;
  platformInfo?: MessagingPlatformInfo | null;
  platformInfoAvailable: boolean;
  channelsHardFailed: boolean;
  currentHomeIdentity: string | null;
}): ExistingCleanupResubmissionVerdict {
  const resolution = evaluatePersistedWeixinCleanup({
    record: {
      version: 1,
      ...input.record,
      message: "",
      unsupported: false,
      updatedAt: 0,
    },
    connectionScope: input.connectionScope,
    connectionMode: input.connectionMode,
    profile: input.profile,
    observedHome: input.observedHome,
    currentAccountFingerprint: input.currentAccountFingerprint,
    platformInfo: input.platformInfo,
    platformInfoAvailable: input.platformInfoAvailable,
    currentHomeIdentity: input.currentHomeIdentity,
  });
  if (resolution.status === "ignore") {
    return { kind: "none", clearObsolete: false };
  }
  if (resolution.status === "stale") {
    return { kind: "none", clearObsolete: true };
  }
  // Active unresolved cleanup for the same bot:
  if (input.platformInfoAvailable && !input.channelsHardFailed && input.currentHomeIdentity === null) {
    return { kind: "none", clearObsolete: true };
  }
  if (!input.record.staleHomeIdentity && input.currentHomeIdentity !== null) {
    return { kind: "block_unknown_home", message: UNKNOWN_ORIGINAL_HOME_MANUAL_VERIFY_MESSAGE };
  }
  return { kind: "resume_cleanup", staleHomeIdentity: input.record.staleHomeIdentity };
}

export function decideWeixinClearHomeRetry(
  recovery: WeixinHomeClearRecovery,
  fresh: WeixinFreshVerificationView,
): WeixinClearHomeRetryDecision {
  if (!fresh.state) {
    return {
      action: "abort_unverified",
      message: "刷新当前微信账号状态失败，暂未执行清理，请稍后重试。",
    };
  }
  if (recovery.hermesHome && fresh.state.hermesHome && fresh.state.hermesHome !== recovery.hermesHome) {
    return {
      action: "abort_stale",
      reason: "当前档案目录已变化，已自动取消本次旧 Home 清理重试。",
    };
  }
  const freshAccountFp = fresh.state.configured.WEIXIN_ACCOUNT_ID?.fingerprint ?? null;
  if (!freshAccountFp) {
    return {
      action: "abort_stale",
      reason: "当前档案已无保存的微信账号，已自动取消本次旧 Home 清理重试。",
    };
  }
  if (recovery.accountFingerprint && freshAccountFp !== recovery.accountFingerprint) {
    return {
      action: "abort_stale",
      reason: "当前档案中的微信账号已被其他操作更换，已自动取消本次旧 Home 清理重试，避免误删新账号配置。",
    };
  }
  if (
    !recovery.accountFingerprint &&
    recovery.previousAccountFingerprint &&
    freshAccountFp === recovery.previousAccountFingerprint
  ) {
    return {
      action: "abort_stale",
      reason: "当前档案中的微信账号仍是原机器人，已自动取消本次旧 Home 清理重试。",
    };
  }
  if (fresh.confirmedNoPriorHome) {
    return { action: "skip_delete_and_enable" };
  }
  if (!fresh.platformOk || fresh.channelsHardFailed) {
    return {
      action: "abort_unverified",
      message: "刷新当前平台与 Home 状态失败，暂未执行清理，请稍后重试。",
    };
  }
  // Never blindly DELETE when the original predecessor Home identity was unknown (initial 503).
  if (!recovery.staleHomeIdentity) {
    return {
      action: "abort_unverified",
      message: UNKNOWN_ORIGINAL_HOME_MANUAL_VERIFY_MESSAGE,
    };
  }
  if (fresh.homeIdentity !== recovery.staleHomeIdentity) {
    return {
      action: "abort_stale",
      reason: "当前微信的 Home 频道已变更为新的目标，已自动取消本次旧 Home 清理重试，避免误删新配置。",
    };
  }
  return { action: "delete_then_enable" };
}

export type WeixinEnableRetryDecision =
  | { action: "abort_stale"; reason: string }
  | { action: "abort_unverified"; message: string }
  | { action: "enable" };

export function decideWeixinEnableRetry(
  enableError: WeixinEnableRetryState,
  fresh: Pick<WeixinFreshVerificationView, "state">,
): WeixinEnableRetryDecision {
  if (!fresh.state) {
    return {
      action: "abort_unverified",
      message: "刷新当前微信账号状态失败，暂未执行启用，请稍后重试。",
    };
  }
  if (enableError.hermesHome && fresh.state.hermesHome && fresh.state.hermesHome !== enableError.hermesHome) {
    return {
      action: "abort_stale",
      reason: "当前档案目录已变化，已自动取消本次启用重试。",
    };
  }
  const freshAccountFp = fresh.state.configured.WEIXIN_ACCOUNT_ID?.fingerprint ?? null;
  if (!freshAccountFp) {
    return {
      action: "abort_stale",
      reason: "当前档案已无保存的微信账号，已自动取消本次启用重试。",
    };
  }
  if (enableError.accountFingerprint && freshAccountFp !== enableError.accountFingerprint) {
    return {
      action: "abort_stale",
      reason: "当前档案中的微信账号已被其他操作更换，已自动取消本次启用重试。",
    };
  }
  return { action: "enable" };
}
