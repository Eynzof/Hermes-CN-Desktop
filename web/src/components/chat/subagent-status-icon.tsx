import { SysFailIcon, SysSuccessIcon } from "@hermes/icons";
import { LoadingIndicator } from "@hermes/shared-ui";
import type { SubagentStatus } from "@/stores/subagents";
import s from "./subagent-panel.module.css";

export function SubagentStatusIcon({ status }: { status: SubagentStatus }) {
  if (status === "running" || status === "queued") {
    return (
      <span
        className={s.statusIcon}
        data-tone="run"
        aria-label={status === "queued" ? "排队中" : "运行中"}
      >
        <LoadingIndicator size="sm" />
      </span>
    );
  }
  if (status === "failed" || status === "interrupted") {
    return (
      <SysFailIcon
        className={s.statusIcon}
        data-tone="err"
        size={16}
        aria-label={status === "interrupted" ? "已停止" : "失败"}
      />
    );
  }
  return <SysSuccessIcon className={s.statusIcon} data-tone="ok" size={16} aria-label="已完成" />;
}
