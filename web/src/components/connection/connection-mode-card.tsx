import { ImNetworkIcon, SysSuccessIcon } from "@hermes/icons";
import type { ConnectionMode, TestConnectionResult } from "@hermes/protocol";
import s from "@/routes/settings.module.css";

export type ConnectionMessage = {
  tone: "ok" | "error";
  text: string;
  hint?: string;
  remoteLoginUrl?: string;
};

const LOCAL_DASHBOARD_RECOVERY_HINT =
  "如果本机已经装了 Hermes，请先运行 hermes dashboard 启动它，确认浏览器能打开 http://127.0.0.1:9119/ 后再试一次。";

export function modeLabel(mode: ConnectionMode | undefined): string {
  if (mode === "remote") return "外部 Hermes · 远程服务器";
  if (mode === "local") return "外部 Hermes · 本机";
  return "内置内核";
}

export function testResultSummary(result: TestConnectionResult): ConnectionMessage {
  if (result.ok) {
    const version = result.version ? ` · Hermes ${result.version}` : "";
    return { tone: "ok", text: `连接正常（${result.baseUrl}${version}）` };
  }
  const detail = result.error ?? "连接失败";
  const parts = [
    `HTTP 接口 ${result.httpOk ? "✓" : `✗${result.httpStatus ? ` (${result.httpStatus})` : ""}`}`,
    `实时连接 ${result.wsOk ? "✓" : "✗"}`,
  ];
  return { tone: "error", text: `${detail}　[${parts.join("，")}]` };
}

export function withLocalDashboardHint(
  message: ConnectionMessage,
  mode: ConnectionMode,
): ConnectionMessage {
  if (mode !== "local" || message.tone !== "error") return message;
  return { ...message, hint: LOCAL_DASHBOARD_RECOVERY_HINT };
}

export function ModeCard({
  active,
  current,
  icon: Icon,
  title,
  description,
  disabled,
  onSelect,
}: {
  active: boolean;
  current: boolean;
  icon: typeof ImNetworkIcon;
  title: string;
  description: string;
  disabled?: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      className={s.approvalModeOption}
      data-active={active ? "true" : undefined}
      role="radio"
      aria-checked={active}
      disabled={disabled}
      onClick={onSelect}
    >
      <span className={s.approvalModeOptionTitle}>
        <Icon size={16} aria-hidden="true" />
        {title}
        {current && <span className={s.approvalModeBadge}>当前目标</span>}
        {active && <SysSuccessIcon size={16} style={{ marginLeft: "auto" }} aria-hidden="true" />}
      </span>
      <span className={s.approvalModeOptionDesc}>{description}</span>
    </button>
  );
}
