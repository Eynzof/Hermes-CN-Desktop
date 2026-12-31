import { formatShortcut } from "@/lib/shortcut-keys";
import type {
  BackgroundGatewayStatus,
  BackgroundSettings,
  CloseWindowBehavior,
  HostOS,
  PlatformConnectionSummary,
} from "@/lib/runtime";
import type { CronJob, PlatformStatus } from "@hermes/protocol";

export const DEFAULT_BACKGROUND_SETTINGS: BackgroundSettings = {
  closeBehavior: "keep-background",
  preventAppNap: true,
  preventSleepDuringWork: true,
  preventSleepOnAcGateway: false,
  wakeReconnectEnabled: true,
  confirmBeforeQuit: true,
};

export interface CloseBehaviorOption {
  value: CloseWindowBehavior;
  label: string;
  description: string;
}

export function getCloseBehaviorOptions(hostOs: HostOS = "macos"): readonly CloseBehaviorOption[] {
  const quitKey = hostOs === "macos" ? formatShortcut("Q", { os: hostOs }) : "退出快捷键";
  return [
    {
      value: "keep-background",
      label: "保持后台常驻（推荐）",
      description: `关闭窗口或按 ${quitKey} 时退回状态栏托盘，继续保持消息网关与定时任务在线；仅在托盘点击「停止后台服务并完全退出」时彻底停止。`,
    },
    {
      value: "hide-only",
      label: "仅隐藏界面",
      description: `关闭窗口时隐藏到托盘，使用 ${quitKey} 时进入退出流程。`,
    },
    {
      value: "quit-all",
      label: "停止后台并完全退出",
      description: "关闭主窗口即进入退出流程（适合不使用消息网关与定时任务的用户）。",
    },
  ];
}

export const CLOSE_BEHAVIOR_OPTIONS: readonly CloseBehaviorOption[] = getCloseBehaviorOptions("macos");

const IM_PLATFORM_META: Record<string, { label: string; route: string }> = {
  feishu: { label: "飞书", route: "/im/feishu" },
  lark: { label: "飞书", route: "/im/feishu" },
  weixin: { label: "微信", route: "/im/weixin" },
  wechat: { label: "微信", route: "/im/weixin" },
  wecom: { label: "企业微信", route: "/im/wecom" },
  wework: { label: "企业微信", route: "/im/wecom" },
  dingtalk: { label: "钉钉", route: "/im/dingtalk" },
  qq: { label: "QQ", route: "/im/qq" },
  qqbot: { label: "QQ", route: "/im/qq" },
  telegram: { label: "Telegram", route: "/im/telegram" },
  slack: { label: "Slack", route: "/im/slack" },
  discord: { label: "Discord", route: "/im/discord" },
};

// Core rolls named profiles into the host response as "profile:platform".
function platformId(id: string): string {
  return id.trim().replace(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}:(?=[^:]+$)/, "").toLowerCase();
}

export function imPlatformLabel(id: string): string {
  const key = platformId(id);
  return IM_PLATFORM_META[key]?.label ?? id;
}

export function imPlatformRoute(id: string): string {
  const key = platformId(id);
  return IM_PLATFORM_META[key]?.route ?? "/im/feishu";
}

export type PlatformHealthTone = "ok" | "warn" | "error" | "idle";

export function platformHealthTone(state: string | null | undefined): PlatformHealthTone {
  const normalized = (state ?? "").trim().toLowerCase();
  if (["connected", "running", "ready", "online"].includes(normalized)) return "ok";
  if (["connecting", "starting", "reconnecting", "draining", "degraded"].includes(normalized)) return "warn";
  if (["error", "failed", "disconnected", "auth_failed", "unauthorized"].includes(normalized)) return "error";
  return "idle";
}

export function platformStateLabel(state: string | null | undefined): string {
  const normalized = (state ?? "").trim().toLowerCase();
  switch (normalized) {
    case "connected":
    case "running":
    case "online":
      return "已连接";
    case "ready":
      return "就绪";
    case "connecting":
    case "starting":
      return "连接中";
    case "reconnecting":
      return "重连中";
    case "degraded":
      return "降级";
    case "error":
    case "failed":
      return "异常";
    case "stopped":
    case "disconnected":
      return "已断开";
    default:
      return state?.trim() || "未连接";
  }
}

export function watchdogPhaseLabel(phase: BackgroundGatewayStatus["watchdogPhase"]): {
  label: string;
  tone: PlatformHealthTone;
  detail: string;
} {
  switch (phase) {
    case "running":
      return { label: "守护运行中", tone: "ok", detail: "后台自动巡检，异常退出时会自动拉起" };
    case "starting":
      return { label: "正在启动 / 重连", tone: "warn", detail: "正在启动或重连消息网关" };
    case "paused":
      return { label: "自动重连已暂停", tone: "error", detail: "连续重试已达上限，可点击「立即唤醒重连」或「重启网关」恢复" };
    case "stopped":
      return { label: "已手动停止", tone: "idle", detail: "网关已手动停止，点击「重启网关」可重新上线" };
    default:
      return { label: "待命（未接入消息平台）", tone: "idle", detail: "接入飞书、微信、企业微信、钉钉、QQ 或 Telegram 后自动保活" };
  }
}

export function mergeGatewayPlatforms(
  rustPlatforms: readonly PlatformConnectionSummary[] | undefined,
  statusPlatforms: Record<string, PlatformStatus> | undefined,
): PlatformConnectionSummary[] {
  const byId = new Map<string, PlatformConnectionSummary>();
  const merge = (item: PlatformConnectionSummary) => {
    const id = platformId(item.id);
    if (platformHealthTone(byId.get(id)?.state) === "ok" && platformHealthTone(item.state) !== "ok") {
      return;
    }
    byId.set(id, { ...item, id });
  };
  rustPlatforms?.forEach(merge);
  if (statusPlatforms) {
    for (const [id, info] of Object.entries(statusPlatforms)) {
      merge({
        id,
        state: info.state,
        errorCode: info.error_code,
        errorMessage: info.error_message,
      });
    }
  }
  return Array.from(byId.values()).sort((a, b) => a.id.localeCompare(b.id));
}

export function formatCronScheduleText(job: CronJob): string {
  if (job.schedule_display?.trim()) return job.schedule_display.trim();
  const sched = job.schedule;
  if (typeof sched === "string") return sched;
  if (sched && typeof sched === "object") {
    if ("display" in sched && typeof sched.display === "string" && sched.display.trim()) {
      return sched.display.trim();
    }
    if ("expr" in sched && typeof sched.expr === "string" && sched.expr.trim()) {
      return sched.expr.trim();
    }
    if ("every_minutes" in sched && typeof sched.every_minutes === "number") {
      return `每 ${sched.every_minutes} 分钟`;
    }
  }
  return "定时计划";
}

export function formatTimestampLabel(value: number | string | null | undefined): string {
  if (value == null || value === "") return "—";
  let date: Date;
  if (typeof value === "number") {
    // Core timestamps may be epoch seconds (< 1e12) or milliseconds.
    date = new Date(value < 1e12 ? value * 1000 : value);
  } else {
    date = new Date(value);
  }
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function wakeReasonLabel(reason: string | null | undefined): string {
  switch (reason) {
    case "system_resume":
      return "系统合盖或休眠唤醒";
    case "network_online":
      return "网络恢复在线";
    case "manual":
      return "手动触发重连";
    case "tray_restart":
      return "托盘重启触发";
    default:
      return reason?.trim() || "—";
  }
}

export function formatQuitConfirmSummary(payload: {
  activeTurns: number;
  activeTasks: number;
  gatewayRunning: boolean;
  connectedPlatforms: readonly string[];
}): string {
  const items: string[] = [];
  if (payload.gatewayRunning) {
    const names = payload.connectedPlatforms.map(imPlatformLabel);
    const uniqueNames = Array.from(new Set(names));
    items.push(
      uniqueNames.length > 0
        ? `消息网关（${uniqueNames.join(" / ")}）正在后台在线守护`
        : "消息网关正在后台运行",
    );
  }
  const tasks = Math.max(payload.activeTurns, payload.activeTasks);
  if (tasks > 0) {
    items.push(`${tasks} 个活跃后台任务或对话回合正在执行`);
  }
  if (items.length === 0) {
    return "完全退出将停止内置内核、定时任务与消息网关。";
  }
  return `当前有${items.join("，以及")}。完全退出会立即停止上述所有后台服务。`;
}
