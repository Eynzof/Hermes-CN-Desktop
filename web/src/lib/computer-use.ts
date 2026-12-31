import { formatChord } from "./shortcut-keys";
import {
  ToolsPostSetupActionStatus,
  ToolsetPostSetupResponse,
} from "@hermes/protocol";
import { detectHostOS, runtime } from "@/lib/runtime";
import { withProfileQuery } from "@/lib/session-profile";
import { fetchJSON, postJSON } from "@/lib/transport";

export type ComputerUsePlatform = "darwin" | "win32" | "linux";
export type ComputerUseArch = "arm64" | "x64";

export interface ComputerUseDoctorCheck {
  label: string;
  status: string;
  message: string;
}

export interface ComputerUseStatus {
  platform: string;
  platform_supported?: boolean;
  installed: boolean;
  version: string | null;
  ready: boolean | null;
  can_grant: boolean;
  checks: ComputerUseDoctorCheck[];
  accessibility: boolean | null;
  screen_recording: boolean | null;
  screen_recording_capturable: boolean | null;
  source: Record<string, unknown> | null;
  error: string | null;
}

export interface ComputerUseGrantResponse {
  ok?: boolean;
  status?: string;
  action?: string;
  running?: boolean;
  message?: string;
  error?: string;
}

export interface ComputerUseActionStatus {
  status?: string;
  running?: boolean;
  exit_code?: number | null;
  lines?: string[];
  output?: string;
  error?: string | null;
}

export type ComputerUseInstallStage =
  | "downloading"
  | "verifying"
  | "extracting"
  | "checking"
  | "done"
  | "error";

export type ComputerUseDownloadSource = "mirror" | "github";

export interface ComputerUseDriverInfo {
  platform: ComputerUsePlatform;
  arch: ComputerUseArch;
  version: string;
  assetName: string;
  expectedSha256: string;
  packageSizeBytes: number;
  mirrorUrl: string | null;
  upstreamUrl: string;
  managedBinaryPath: string;
  installedByDesktop: boolean;
  activeGatewayHasManagedEnv: boolean;
  appBundlePath?: string | null;
  inApplicationsDir?: boolean;
  needsApplicationsInstall?: boolean;
}

export type ComputerUsePermissionSettingsTarget = "accessibility" | "screen_recording";

export interface ComputerUsePrepareMacosAppResult {
  ok: boolean;
  appBundlePath: string;
  binaryPath: string;
  inApplicationsDir: boolean;
  needsGatewayRestart: boolean;
  migratedFromLegacy: boolean;
  staleDuplicatesCleaned: boolean;
}

export interface ComputerUseOpenPermissionSettingsResult {
  ok: boolean;
  target: ComputerUsePermissionSettingsTarget;
}

export interface ComputerUseRevealDriverAppResult {
  ok: boolean;
  appBundlePath: string;
}

export interface ComputerUseResetMacosPermissionsResult {
  ok: boolean;
  cleanedDuplicates: boolean;
}

export interface ComputerUseInstallDriverInput {
  force?: boolean;
}

export interface ComputerUseInstallProgressPayload {
  stage: ComputerUseInstallStage;
  source: ComputerUseDownloadSource;
  downloadedBytes: number;
  totalBytes: number | null;
  message: string;
}

export interface ComputerUseInstallDriverResult {
  ok: boolean;
  binaryPath: string;
  version: string;
  source: ComputerUseDownloadSource;
  sha256Verified: boolean;
  needsGatewayRestart: boolean;
}

export interface ComputerUseUninstallDriverResult {
  ok: boolean;
  removed: boolean;
}

export interface ComputerUseBridge {
  computerUseDriverInfo(): Promise<ComputerUseDriverInfo>;
  computerUseInstallDriver(
    input?: ComputerUseInstallDriverInput,
  ): Promise<ComputerUseInstallDriverResult>;
  computerUseUninstallDriver(): Promise<ComputerUseUninstallDriverResult>;
  onComputerUseInstallProgress(
    handler: (payload: ComputerUseInstallProgressPayload) => void,
  ): () => void;
  computerUsePrepareMacosApp?: () => Promise<ComputerUsePrepareMacosAppResult>;
  computerUseOpenPermissionSettings?: (input: {
    target: ComputerUsePermissionSettingsTarget;
  }) => Promise<ComputerUseOpenPermissionSettingsResult>;
  computerUseRevealDriverApp?: () => Promise<ComputerUseRevealDriverAppResult>;
  computerUseResetMacosPermissions?: () => Promise<ComputerUseResetMacosPermissionsResult>;
}

export const CUA_DRIVER_BUNDLE_ID = "com.trycua.driver";
export const CUA_POST_SETUP_KEY = "cua_driver";
export const TCC_RESET_COMMAND =
  `tccutil reset Accessibility ${CUA_DRIVER_BUNDLE_ID} && tccutil reset ScreenCapture ${CUA_DRIVER_BUNDLE_ID}`;
export const PERMISSION_FOCUS_THROTTLE_MS = 1_200;
export const PERMISSION_POLL_INTERVAL_MS = 2_500;
export const PERMISSION_POLL_MAX_MS = 120_000;

export interface HardBlockedGuardrailItem {
  label: string;
  mono: boolean;
}

const HARD_BLOCKED_BY_PLATFORM: Record<
  ComputerUsePlatform,
  readonly HardBlockedGuardrailItem[]
> = {
  win32: [
    { label: formatChord("Win+L", "windows"), mono: true },
    { label: formatChord("Control+Alt+Delete", "windows"), mono: true },
    { label: formatChord("Alt+F4", "windows"), mono: true },
    { label: "危险终端键入", mono: false },
  ],
  darwin: [
    { label: formatChord("Control+Meta+Q", "macos"), mono: true },
    { label: formatChord("Mod+Shift+Q", "macos"), mono: true },
    { label: formatChord("Mod+Shift+Backspace", "macos"), mono: true },
    { label: "危险终端键入", mono: false },
  ],
  linux: [
    { label: formatChord("Super+L", "linux"), mono: true },
    { label: formatChord("Control+Alt+Delete", "linux"), mono: true },
    { label: formatChord("Alt+F4", "linux"), mono: true },
    { label: "危险终端键入", mono: false },
  ],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNullableBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function asNullableString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function normalizeComputerUseStatus(raw: unknown): ComputerUseStatus {
  const data = isRecord(raw) ? raw : {};
  const rawChecks = Array.isArray(data.checks) ? data.checks : [];
  const checks: ComputerUseDoctorCheck[] = [];
  for (const item of rawChecks) {
    if (!isRecord(item)) continue;
    const label = String(item.label ?? item.name ?? "").trim();
    if (!label) continue;
    checks.push({
      label,
      status: String(item.status ?? "").trim() || "unknown",
      message: String(item.message ?? "").trim(),
    });
  }

  return {
    platform: typeof data.platform === "string" && data.platform.trim() ? data.platform.trim() : "",
    platform_supported:
      typeof data.platform_supported === "boolean" ? data.platform_supported : undefined,
    installed: Boolean(data.installed),
    version: asNullableString(data.version),
    ready: asNullableBoolean(data.ready),
    can_grant: Boolean(data.can_grant),
    checks,
    accessibility: asNullableBoolean(data.accessibility),
    screen_recording: asNullableBoolean(data.screen_recording),
    screen_recording_capturable: asNullableBoolean(data.screen_recording_capturable),
    source: isRecord(data.source) ? data.source : null,
    error: asNullableString(data.error),
  };
}

export async function fetchComputerUseStatus(
  profile?: string | null,
  signal?: AbortSignal,
): Promise<ComputerUseStatus> {
  const raw = await fetchJSON<unknown>(
    withProfileQuery("/api/tools/computer-use/status", profile),
    { signal },
  );
  return normalizeComputerUseStatus(raw);
}

export async function requestComputerUsePermissionsGrant(
  profile?: string | null,
): Promise<ComputerUseGrantResponse> {
  return postJSON<ComputerUseGrantResponse>(
    withProfileQuery("/api/tools/computer-use/permissions/grant", profile),
    {},
  );
}

export async function fetchComputerUseGrantActionStatus(
  signal?: AbortSignal,
): Promise<ComputerUseActionStatus> {
  return fetchJSON<ComputerUseActionStatus>(
    "/api/actions/computer-use-grant/status?lines=20",
    { signal },
  );
}

export async function startComputerUsePostSetup(
  profile?: string | null,
): Promise<ToolsetPostSetupResponse> {
  const trimmed = profile?.trim();
  return postJSON(
    withProfileQuery("/api/tools/toolsets/computer_use/post-setup", trimmed),
    { key: CUA_POST_SETUP_KEY, ...(trimmed ? { profile: trimmed } : {}) },
    ToolsetPostSetupResponse,
  );
}

export async function fetchComputerUsePostSetupStatus(
  signal?: AbortSignal,
): Promise<ToolsPostSetupActionStatus> {
  return fetchJSON(
    "/api/actions/tools-post-setup/status?lines=40",
    { signal },
    ToolsPostSetupActionStatus,
  );
}

export function isActionRunning(
  data?: { running?: boolean; status?: string } | null,
): boolean {
  if (!data) return false;
  if (data.running === true) return true;
  const st = (data.status ?? "").toLowerCase();
  return st === "running" || st === "started" || st === "in_progress";
}

export function isUnsupportedDesktopIpcError(error: unknown): boolean {
  if (!error) return false;
  const record = isRecord(error) ? error : null;
  const code = typeof record?.code === "string" ? record.code.toLowerCase() : "";
  if (code === "command_not_found") {
    return true;
  }
  const message =
    error instanceof Error
      ? error.message
      : typeof record?.message === "string"
        ? record.message
        : String(error);
  return (
    /\bcommand\b[^\n]*\bnot found\b/i.test(message) ||
    /\bunknown command\b/i.test(message) ||
    /\bcommand\b[^\n]*\bnot allowed\b/i.test(message) ||
    /\bnot allowed by acl\b/i.test(message) ||
    /cannot read properties of undefined/i.test(message)
  );
}

export function isManagedDesktopMode(): boolean {
  if (typeof window === "undefined") return false;
  return runtime.platform === "tauri" && runtime.isManaged();
}

export function canUseNativeComputerUseDriver(): boolean {
  if (!isManagedDesktopMode()) return false;
  return typeof window.hermesDesktop?.computerUseInstallDriver === "function";
}

export async function fetchComputerUseDriverInfo(): Promise<ComputerUseDriverInfo | null> {
  if (!isManagedDesktopMode()) return null;
  const fn = window.hermesDesktop?.computerUseDriverInfo;
  if (typeof fn !== "function") return null;
  try {
    return await fn();
  } catch (error) {
    if (isUnsupportedDesktopIpcError(error)) return null;
    throw error;
  }
}

export async function installComputerUseDriverNative(
  input?: ComputerUseInstallDriverInput,
): Promise<ComputerUseInstallDriverResult> {
  const fn = window.hermesDesktop?.computerUseInstallDriver;
  if (typeof fn !== "function") {
    throw new Error("Command computer_use_install_driver not found");
  }
  return fn(input);
}

export async function uninstallComputerUseDriverNative(): Promise<ComputerUseUninstallDriverResult> {
  const fn = window.hermesDesktop?.computerUseUninstallDriver;
  if (typeof fn !== "function") {
    throw new Error("Command computer_use_uninstall_driver not found");
  }
  return fn();
}

export function subscribeComputerUseInstallProgress(
  handler: (payload: ComputerUseInstallProgressPayload) => void,
): () => void {
  const sub = window.hermesDesktop?.onComputerUseInstallProgress;
  if (typeof sub !== "function") return () => {};
  return sub(handler);
}

export function canPrepareMacosAppNative(): boolean {
  return isManagedDesktopMode() && typeof window.hermesDesktop?.computerUsePrepareMacosApp === "function";
}

export function canRevealDriverAppNative(): boolean {
  return isManagedDesktopMode() && typeof window.hermesDesktop?.computerUseRevealDriverApp === "function";
}

export function canResetMacosPermissionsNative(): boolean {
  return isManagedDesktopMode() && typeof window.hermesDesktop?.computerUseResetMacosPermissions === "function";
}

export async function prepareMacosAppNative(): Promise<ComputerUsePrepareMacosAppResult | null> {
  if (!isManagedDesktopMode()) return null;
  const fn = window.hermesDesktop?.computerUsePrepareMacosApp;
  if (typeof fn !== "function") return null;
  try {
    return await fn();
  } catch (error) {
    if (isUnsupportedDesktopIpcError(error)) return null;
    throw error;
  }
}

export async function openPermissionSettingsNative(
  target: ComputerUsePermissionSettingsTarget,
): Promise<ComputerUseOpenPermissionSettingsResult | null> {
  if (!isManagedDesktopMode()) return null;
  const fn = window.hermesDesktop?.computerUseOpenPermissionSettings;
  if (typeof fn !== "function") return null;
  try {
    return await fn({ target });
  } catch (error) {
    if (isUnsupportedDesktopIpcError(error)) return null;
    throw error;
  }
}

export async function revealDriverAppNative(): Promise<ComputerUseRevealDriverAppResult | null> {
  if (!isManagedDesktopMode()) return null;
  const fn = window.hermesDesktop?.computerUseRevealDriverApp;
  if (typeof fn !== "function") return null;
  try {
    return await fn();
  } catch (error) {
    if (isUnsupportedDesktopIpcError(error)) return null;
    throw error;
  }
}

export async function resetMacosPermissionsNative(): Promise<ComputerUseResetMacosPermissionsResult | null> {
  if (!isManagedDesktopMode()) return null;
  const fn = window.hermesDesktop?.computerUseResetMacosPermissions;
  if (typeof fn !== "function") return null;
  try {
    return await fn();
  } catch (error) {
    if (isUnsupportedDesktopIpcError(error)) return null;
    throw error;
  }
}

export function normalizePlatformKey(raw?: string | null): ComputerUsePlatform | null {
  const value = (raw ?? "").trim().toLowerCase();
  if (value === "darwin" || value === "macos" || value === "mac") return "darwin";
  if (value === "win32" || value === "windows" || value === "win") return "win32";
  if (value === "linux") return "linux";
  return null;
}

export function resolveEffectivePlatform(
  status?: ComputerUseStatus | null,
  driverInfo?: ComputerUseDriverInfo | null,
): ComputerUsePlatform {
  const fromStatus = normalizePlatformKey(status?.platform);
  if (fromStatus) return fromStatus;
  const fromDriver = normalizePlatformKey(driverInfo?.platform);
  if (fromDriver) return fromDriver;
  const host = detectHostOS();
  if (host === "macos") return "darwin";
  if (host === "linux") return "linux";
  return "win32";
}

export function defaultNoOverlayForPlatform(platform: ComputerUsePlatform): boolean {
  return platform === "darwin" || platform === "linux";
}

export function resolveNoOverlayValue(
  config: Record<string, any> | undefined,
  platform: ComputerUsePlatform,
): boolean {
  const raw = config?.computer_use?.no_overlay;
  if (typeof raw === "boolean") return raw;
  return defaultNoOverlayForPlatform(platform);
}

export function formatDriverPlatformLabel(
  platform: ComputerUsePlatform,
  arch?: string | null,
): string {
  const normalizedArch = (arch ?? "").trim().toLowerCase();
  if (platform === "darwin") {
    if (normalizedArch === "arm64") return "macOS Apple Silicon";
    if (normalizedArch === "x64") return "macOS Intel";
    return "macOS";
  }
  if (platform === "win32") {
    if (normalizedArch === "arm64") return "Windows arm64";
    return "Windows x64";
  }
  if (normalizedArch === "arm64") return "Linux arm64";
  return "Linux x64";
}

export function formatBytesMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatShortSha256(sha256: string): string {
  const clean = sha256.trim();
  if (clean.length <= 18) return clean;
  return `${clean.slice(0, 8)}…${clean.slice(-7)}`;
}

export function formatVersionTag(version?: string | null): string | null {
  const clean = (version ?? "").trim();
  if (!clean) return null;
  if (clean.toLowerCase().startsWith("cua-driver")) return clean;
  if (/^v?\d+\.\d+(?:\.\d+)?(?:[-+.\w]*)?$/i.test(clean)) {
    return clean.startsWith("v") || clean.startsWith("V")
      ? `cua-driver ${clean}`
      : `cua-driver v${clean}`;
  }
  return clean;
}

export function extractActionLogTail(
  data?: { lines?: string[]; output?: string } | null,
): string | null {
  if (!data) return null;
  if (Array.isArray(data.lines)) {
    for (let i = data.lines.length - 1; i >= 0; i -= 1) {
      const line = data.lines[i]?.trim();
      if (line) return line;
    }
  }
  if (typeof data.output === "string") {
    const parts = data.output.split(/\r?\n/);
    for (let i = parts.length - 1; i >= 0; i -= 1) {
      const line = parts[i]?.trim();
      if (line) return line;
    }
  }
  return null;
}

export function resolveActionFailure(
  data: {
    status?: string;
    exit_code?: number | null;
    lines?: string[];
    output?: string;
    error?: string | null;
  },
  fallback: string,
): string | null {
  const failed =
    (typeof data.exit_code === "number" && data.exit_code !== 0) ||
    Boolean(data.error) ||
    ["failed", "error"].includes((data.status ?? "").toLowerCase());
  if (!failed) return null;
  const tail = extractActionLogTail(data);
  if (data.error && data.error.trim()) return data.error.trim();
  if (tail) return tail;
  if (typeof data.exit_code === "number" && data.exit_code !== 0) {
    return `${fallback}（退出码 ${data.exit_code}）`;
  }
  return fallback;
}

export function computeInstallProgressView(
  progress: ComputerUseInstallProgressPayload | null,
  fallbackTotalBytes?: number | null,
): {
  step: 1 | 2 | 3;
  percent: number;
  percentLabel: string;
  detailText: string;
} {
  if (!progress) {
    return {
      step: 1,
      percent: 6,
      percentLabel: "准备中",
      detailText: "正在连接下载源",
    };
  }
  const sourceLabel = progress.source === "mirror" ? "国内加速镜像" : "GitHub 官方源";
  if (progress.stage === "downloading") {
    const total =
      progress.totalBytes && progress.totalBytes > 0
        ? progress.totalBytes
        : fallbackTotalBytes && fallbackTotalBytes > 0
          ? fallbackTotalBytes
          : null;
    if (total) {
      const pct = Math.min(100, Math.max(2, Math.round((progress.downloadedBytes / total) * 100)));
      return {
        step: 1,
        percent: pct,
        percentLabel: `${pct}%`,
        detailText: `下载中 · ${sourceLabel} · ${formatBytesMb(progress.downloadedBytes)} / ${formatBytesMb(total)}`,
      };
    }
    return {
      step: 1,
      percent: 35,
      percentLabel: "下载中",
      detailText:
        progress.downloadedBytes > 0
          ? `下载中 · ${sourceLabel} · ${formatBytesMb(progress.downloadedBytes)}`
          : progress.message || `下载中 · ${sourceLabel}`,
    };
  }
  if (progress.stage === "verifying") {
    return {
      step: 2,
      percent: 100,
      percentLabel: "校验中",
      detailText: progress.message || "正在校验 SHA-256 完整性",
    };
  }
  if (progress.stage === "extracting") {
    return {
      step: 2,
      percent: 100,
      percentLabel: "解压中",
      detailText: progress.message || "正在解压驱动文件",
    };
  }
  if (progress.stage === "checking") {
    return {
      step: 3,
      percent: 100,
      percentLabel: "体检中",
      detailText: progress.message || "正在执行 cua-driver doctor 体检",
    };
  }
  if (progress.stage === "done") {
    return {
      step: 3,
      percent: 100,
      percentLabel: "100%",
      detailText: progress.message || "驱动安装与体检已完成",
    };
  }
  return {
    step: 1,
    percent: 0,
    percentLabel: "失败",
    detailText: progress.message || "驱动安装失败",
  };
}

export function hardBlockedGuardrailsForPlatform(
  platform: ComputerUsePlatform,
): readonly HardBlockedGuardrailItem[] {
  return HARD_BLOCKED_BY_PLATFORM[platform];
}

export function normalizeDoctorCheckStatus(status: string): "pass" | "warn" | "fail" {
  const lower = status.trim().toLowerCase();
  if (lower === "pass" || lower === "ok" || lower === "ready" || lower === "passed") {
    return "pass";
  }
  if (lower === "warn" || lower === "warning" || lower === "degraded" || lower === "skip") {
    return "warn";
  }
  return "fail";
}

export function extractStatusBinaryPath(status?: ComputerUseStatus | null): string | null {
  const source = status?.source;
  if (!source) return null;
  for (const key of ["binary", "binary_path", "path", "executable", "cmd"]) {
    const val = source[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return null;
}

export type ComputerUseBadgeTone = "neutral" | "ok" | "warn" | "err" | "info";

export interface ComputerUseBadgeMeta {
  text: string;
  tone: ComputerUseBadgeTone;
}

export interface ComputerUseReadinessInput {
  isInstalling: boolean;
  driverInstalled: boolean;
  pendingGatewayEnv: boolean;
  toolsetEnabled: boolean;
  needsPermissions: boolean;
  driverReady: boolean;
  statusError: string | null | undefined;
  statusReady: boolean | null | undefined;
}

export function resolveOverviewBadge(input: ComputerUseReadinessInput): ComputerUseBadgeMeta {
  if (input.isInstalling) return { text: "安装中", tone: "info" };
  if (!input.driverInstalled) return { text: "未安装", tone: "neutral" };
  if (input.pendingGatewayEnv) return { text: "待重启内核", tone: "warn" };
  if (!input.toolsetEnabled) return { text: "已停用", tone: "neutral" };
  if (input.needsPermissions) return { text: "需授权", tone: "warn" };
  if (input.statusError || input.statusReady === false) return { text: "检测异常", tone: "err" };
  if (input.driverReady) return { text: "已就绪", tone: "ok" };
  return { text: "已安装", tone: "neutral" };
}

export function resolveDriverCardBadge(input: ComputerUseReadinessInput): ComputerUseBadgeMeta {
  if (input.isInstalling) return { text: "安装中", tone: "info" };
  if (!input.driverInstalled) return { text: "未安装", tone: "neutral" };
  if (input.pendingGatewayEnv) return { text: "已安装 · 待重启内核", tone: "warn" };
  if (input.needsPermissions) return { text: "已安装 · 待授权", tone: "warn" };
  if (input.statusError || input.statusReady === false) return { text: "检测异常", tone: "err" };
  if (input.driverReady) return { text: "运行正常", tone: "ok" };
  return { text: "已安装", tone: "neutral" };
}

export function resolveApprovalBadge(mode: "default" | "smart" | "yolo"): ComputerUseBadgeMeta {
  if (mode === "yolo") return { text: "自动放行", tone: "warn" };
  if (mode === "default") return { text: "每次确认", tone: "ok" };
  return { text: "智能审批", tone: "ok" };
}

export function resolveComputerUseError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === "string" && error.trim()) return error;
  return fallback;
}

export function isApplicationsPermissionError(error: unknown): boolean {
  const message = resolveComputerUseError(error, "");
  return /permission denied|eacces|eperm|os error 13|read-only|无法写入|无写入权限|没有写入权限|缺少权限|只读/i.test(
    message,
  );
}

export function resolvePrepareMacosAppNotice(result: ComputerUsePrepareMacosAppResult): string {
  if (result.needsGatewayRestart) {
    return result.migratedFromLegacy
      ? "已将 CuaDriver.app 迁移至「应用程序」目录，请重启内置内核生效"
      : "已清理旧版驱动登记，请重启内置内核生效";
  }
  if (result.migratedFromLegacy) {
    return "已将 CuaDriver.app 迁移至「应用程序」目录，现在可继续开启系统权限";
  }
  if (result.staleDuplicatesCleaned) {
    return "已清理旧版重复驱动登记";
  }
  return "已确认 CuaDriver.app 位于「应用程序」目录";
}

export interface ComputerUseDoctorSummary {
  total: number;
  passCount: number;
  warnCount: number;
  failCount: number;
  worstStatus: "pass" | "warn" | "fail";
  hasDuplicateCopiesWarning: boolean;
  summaryText: string;
}

export function summarizeDoctorChecks(
  checks: readonly ComputerUseDoctorCheck[],
): ComputerUseDoctorSummary {
  let passCount = 0;
  let warnCount = 0;
  let failCount = 0;
  let hasDuplicateCopiesWarning = false;
  for (const check of checks) {
    const state = normalizeDoctorCheckStatus(check.status);
    if (state === "pass") passCount += 1;
    else if (state === "warn") warnCount += 1;
    else failCount += 1;
    if (
      state !== "pass" &&
      /duplicate\s+cop(?:y|ies)|multiple\s+cop(?:y|ies)|重复副本|重复登记/i.test(
        `${check.label} ${check.message}`,
      )
    ) {
      hasDuplicateCopiesWarning = true;
    }
  }
  const parts: string[] = [];
  if (passCount > 0) parts.push(`${passCount} 项通过`);
  if (warnCount > 0) parts.push(`${warnCount} 项提醒`);
  if (failCount > 0) parts.push(`${failCount} 项异常`);
  return {
    total: checks.length,
    passCount,
    warnCount,
    failCount,
    worstStatus: failCount > 0 ? "fail" : warnCount > 0 ? "warn" : "pass",
    hasDuplicateCopiesWarning,
    summaryText: parts.length > 0 ? `驱动体检：${parts.join(" · ")}` : "驱动体检",
  };
}

export function resolveMacPermissionBadge(
  kind: ComputerUsePermissionSettingsTarget,
  opts: {
    driverInstalled: boolean;
    coreDetectedInstalled: boolean;
    accessibilityGranted: boolean;
    screenRecordingGranted: boolean;
    screenCapturable: boolean | null | undefined;
  },
): ComputerUseBadgeMeta {
  if (!opts.driverInstalled) return { text: "待安装驱动", tone: "neutral" };
  if (!opts.coreDetectedInstalled) return { text: "待重启内核", tone: "neutral" };
  if (kind === "accessibility") {
    return opts.accessibilityGranted ? { text: "已授予", tone: "ok" } : { text: "未授权", tone: "err" };
  }
  if (!opts.screenRecordingGranted) return { text: "未授权", tone: "err" };
  if (opts.screenCapturable === false) return { text: "屏幕不可捕获", tone: "warn" };
  return { text: "已授予", tone: "ok" };
}
