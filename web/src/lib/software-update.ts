import type { SoftwareUpdateComponent, SoftwareUpdateState } from "@hermes/protocol";
import { DESKTOP_VERSION } from "./build-info";
import { flushUiStore, readUiValue, writeUiValue } from "./ui-store";
import { runtime } from "./runtime";
import { forceExistingGatewayReconnect } from "./gateway-client";
import { queryClient } from "./query-client";
import { reportUpdateOutcome } from "./telemetry";
import { markSoftwareUpdateCheckRequested, observeSoftwareUpdateTransition } from "./telemetry-stability";

export const UPDATE_REMINDER_KEY = "software-update.remind-after";
export const UPDATE_ROUTE_KEY = "software-update.return-route";
export const UPDATE_INTERVAL_MS = 12 * 60 * 60 * 1000;
export const UPDATE_REMIND_MS = 24 * 60 * 60 * 1000;

export type UpdateChannelSegment = "stable" | "beta" | "prototype";

const CHANNEL_LABELS: Record<string, string> = {
  stable: "稳定版",
  beta: "测试版",
  canary: "内测版（预览通道）",
  prototype: "内测版",
};

const PHASE_LABELS: Record<SoftwareUpdateState["phase"], string> = {
  idle: "空闲",
  checking: "检查中",
  available: "有可用更新",
  downloading: "下载中",
  ready: "已就绪",
  waiting: "等待任务结束",
  applying: "安装中",
  completed: "已完成",
  error: "未完成",
};

export const INITIAL_UPDATE_STATE: SoftwareUpdateState = {
  phase: "idle",
  currentVersion: DESKTOP_VERSION,
  uiVersion: DESKTOP_VERSION,
  uiHotfixActive: false,
  uiHotfixInstalledAt: null,
  channel: "stable",
  customSource: false,
  development: false,
  checkedAt: null,
  targets: [],
  progress: null,
  downloadedBytes: 0,
  totalBytes: null,
  currentComponent: null,
  error: null,
  warnings: [],
  activities: [],
  activityError: null,
  downloadSource: null,
  reloadRequired: false,
  completedAt: null,
};

let snapshot = INITIAL_UPDATE_STATE;
const subscribers = new Set<() => void>();
export const getSoftwareUpdateState = () => snapshot;
export function subscribeSoftwareUpdate(listener: () => void) {
  subscribers.add(listener);
  return () => { subscribers.delete(listener); };
}
export function acceptSoftwareUpdateState(state: SoftwareUpdateState) {
  const outcome = observeSoftwareUpdateTransition(snapshot, state);
  snapshot = state;
  subscribers.forEach((listener) => listener());
  if (outcome) reportUpdateOutcome(outcome);
}

async function invoke(operation: (() => Promise<SoftwareUpdateState>) | undefined) {
  try {
    if (!operation) throw new Error("请重启桌面端后再使用软件更新。");
    const result = await operation();
    acceptSoftwareUpdateState(result);
    return result;
  } catch (error) {
    acceptSoftwareUpdateState({ ...snapshot, error: { code: "bridge_error", message: "操作未完成，请稍后重试。", detail: String(error) } });
    return snapshot;
  }
}

export const refreshSoftwareUpdate = () => invoke(window.hermesDesktop?.softwareUpdateSnapshot);
export const checkSoftwareUpdate = (component: SoftwareUpdateComponent = "all") => {
  markSoftwareUpdateCheckRequested(component);
  return invoke(window.hermesDesktop?.softwareUpdateCheck ? () => window.hermesDesktop!.softwareUpdateCheck!(component) : undefined);
};
export const downloadSoftwareUpdate = () => invoke(window.hermesDesktop?.softwareUpdateDownload);
export const cancelSoftwareUpdate = () => invoke(window.hermesDesktop?.softwareUpdateCancel);

async function saveUpdateContext() {
  window.dispatchEvent(new Event("hermes-before-update"));
  writeUiValue(UPDATE_ROUTE_KEY, window.location.hash);
  try { await flushUiStore(); } catch (error) {
    acceptSoftwareUpdateState({ ...snapshot, error: { code: "draft_save_failed", message: "草稿还没保存，请稍后再更新。", detail: String(error) } });
    return false;
  }
  return true;
}

export async function applySoftwareUpdate() {
  if (!await saveUpdateContext()) return snapshot;
  const result = await invoke(window.hermesDesktop?.softwareUpdateApply);
  if (result.reloadRequired) {
    // IPC has resolved. Reloading earlier causes WebView to replay the mutation.
    window.location.reload();
  } else if (result.phase === "completed" || result.phase === "error") {
    await runtime.refreshGatewayUrl().catch(() => undefined);
    forceExistingGatewayReconnect("software-update");
    window.dispatchEvent(new Event("hermes-runtime-changed"));
    await queryClient.invalidateQueries({ queryKey: ["desktop-runtime-info"] });
  }
  return result;
}

export async function rollbackSoftwareUpdate(component: "runtime" | "ui") {
  if (!await saveUpdateContext()) return snapshot;
  const result = await invoke(window.hermesDesktop?.softwareUpdateRollback ? () => window.hermesDesktop!.softwareUpdateRollback!(component) : undefined);
  if (result.reloadRequired) {
    window.location.reload();
  } else if (component === "runtime") {
    await runtime.refreshGatewayUrl().catch(() => undefined);
    forceExistingGatewayReconnect("software-update-rollback");
    await queryClient.invalidateQueries({ queryKey: ["desktop-runtime-info"] });
  }
  return result;
}

/** One-step restore to the bundled embedded UI (clears disk hotfix overlay). */
export const restoreBundledUi = () => rollbackSoftwareUpdate("ui");

export function formatUpdateChannelLabel(channel: string): string {
  const normalized = channel.trim().toLowerCase();
  return CHANNEL_LABELS[normalized] ?? "自定义渠道";
}

export function resolveChannelSegmentValue(channel: string): UpdateChannelSegment {
  const normalized = channel.trim().toLowerCase();
  if (normalized === "beta") return "beta";
  if (normalized === "prototype" || normalized === "canary") return "prototype";
  return "stable";
}

export function formatUpdatePhaseLabel(phase: SoftwareUpdateState["phase"]): string {
  return PHASE_LABELS[phase] ?? "空闲";
}

export function formatDownloadSourceLabel(
  downloadSource: string | null | undefined,
  customSource: boolean,
): string {
  const trimmed = (downloadSource ?? "").trim();
  if (!trimmed) return "尚未下载";
  if (trimmed === "github-release" || trimmed === "备用下载站") return "备用下载站";
  // copy-allow: normalize legacy backend source ID into Chinese channel display name
  if ((trimmed === "cloudflare-cache" || trimmed === "主下载站") && !customSource) {
    return "主下载站";
  }
  return "自定义镜像";
}

export function maskDeviceId(deviceId: string): string {
  const trimmed = deviceId.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 6) {
    return `${trimmed.slice(0, 2)}••••${trimmed.slice(-2)}`;
  }
  if (trimmed.length <= 12) {
    return `${trimmed.slice(0, 3)}••••${trimmed.slice(-3)}`;
  }
  const prefixLen = Math.min(8, Math.max(4, trimmed.length - 8));
  return `${trimmed.slice(0, prefixLen)}••••${trimmed.slice(-4)}`;
}

export function formatUiHotfixInstalledAt(installedAt: string | null | undefined): string | null {
  const trimmed = (installedAt ?? "").trim();
  if (!trimmed) return null;
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function updateIdentity(state: SoftwareUpdateState): string {
  return `${state.channel}:${state.targets.map((target) => `${target.kind}:${target.version}`).join("|")}`;
}

export function shouldRemindUpdate(state: SoftwareUpdateState, remembered: Record<string, number>, now = Date.now()) {
  return ["available", "ready"].includes(state.phase) && state.targets.length > 0
    && state.activities.length === 0 && !state.activityError
    && (remembered[`${updateIdentity(state)}:${state.phase === "ready" ? "ready" : "available"}`] ?? 0) <= now;
}

export function postponeUpdate(state: SoftwareUpdateState, now = Date.now()) {
  const remembered = readUiValue<Record<string, number>>(UPDATE_REMINDER_KEY, {});
  // Keep only unexpired reminders; a new version has its own identity.
  const next = Object.fromEntries(Object.entries(remembered).filter(([, until]) => until > now));
  next[`${updateIdentity(state)}:${state.phase === "ready" ? "ready" : "available"}`] = now + UPDATE_REMIND_MS;
  writeUiValue(UPDATE_REMINDER_KEY, next);
}

export function updateStatusLabel(state: SoftwareUpdateState): string {
  switch (state.phase) {
    case "checking": return "正在检查更新";
    case "available": return "有可用更新";
    case "downloading": return state.progress == null ? "更新下载中" : `更新下载中 ${Math.floor(state.progress)}%`;
    case "ready": return "更新已就绪";
    case "waiting": return "任务结束后可更新";
    case "applying": return "正在应用更新";
    case "error": return "更新未完成";
    default: return `v${state.currentVersion}`;
  }
}

/** 没有可用更新（idle / completed）时状态栏只显示版本，不带升级图标。 */
export function showsUpdateIndicator(state: SoftwareUpdateState): boolean {
  return state.phase !== "idle" && state.phase !== "completed";
}

const PASSIVE_CHECK_ERROR_CODES = new Set([
  "source_unconfigured",
]);

const CHECK_WARNING_DERIVED_ERROR_CODES = new Set([
  "update_failed",
  "incompatible",
  "check_failed",
  "network_error",
  "offline",
  "unauthorized",
  "unauthenticated",
  "forbidden",
  "invite_required",
]);

/**
 * 判断当前 `phase === "error"` 是否仅来自静默/被动检查更新阶段（无待装目标、无下载/安装进度）：
 * - Rust `software_update_check` 失败时 `targets` 为空，并把 `warnings[0]` 写入 `error`
 *   （未配置/无内测邀请为 `source_unconfigured`，离线/超时/缺 device ID 等为 `update_failed`）。
 * - 若 `warnings` 中任一项包含 `verification_failed`（防止多组件检查掩盖签名校验失败），
 *   或属于主动操作失败（下载、校验、安装、回滚、草稿保存、状态落盘）或已有待装 `targets`，均返回 false。
 */
export function isPassiveUpdateCheckError(state: SoftwareUpdateState): boolean {
  if (state.phase !== "error") return false;
  if (state.targets.length > 0) return false;
  if (state.currentComponent != null || state.downloadedBytes > 0 || state.progress != null) {
    return false;
  }
  if (state.warnings.some((w) => w.code.trim().toLowerCase() === "verification_failed")) {
    return false;
  }
  const code = state.error?.code?.trim().toLowerCase();
  if (!code) return false;
  if (PASSIVE_CHECK_ERROR_CODES.has(code)) return true;
  if (!CHECK_WARNING_DERIVED_ERROR_CODES.has(code)) return false;

  const firstWarning = state.warnings[0];
  return Boolean(
    firstWarning &&
      firstWarning.code.trim().toLowerCase() === code &&
      firstWarning.detail === state.error?.detail,
  );
}

export function updateImpact(state: SoftwareUpdateState): string {
  if (state.targets.some((target) => target.kind === "app")) return "下载期间可以继续使用，安装时需要重启应用。";
  if (state.targets.some((target) => target.kind === "runtime")) return "应用更新时会短暂重启内核，对话和设置将保留。";
  return "应用更新时会刷新界面，内核无需重启。";
}

export function applyUpdateLabel(state: SoftwareUpdateState): string {
  if (state.targets.some((target) => target.kind === "app")) return "重启应用并安装";
  if (state.targets.some((target) => target.kind === "runtime")) return "重启内核并应用";
  return "刷新界面并应用";
}
