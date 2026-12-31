import {
  CtrlArrowRightIcon,
  CtrlChevronDownIcon,
  CtrlSpinnerIcon,
  DocFileIcon,
  DocFolderOpenIcon,
  ImRefreshIcon,
  SysClockIcon,
  SysFailIcon,
  SysSuccessIcon,
  SysWarnIcon,
} from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import {
  redactDiagnosticText,
  resolveConfigIssueTarget,
  type ConfigIssueItem,
  type DoctorAction,
  type DoctorCheckItem,
  type DoctorCheckStatus,
} from "@/lib/community-doctor";
import rowStyles from "./doctor-check-row.module.css";
import s from "./community-doctor.module.css";

interface DoctorCheckRowProps {
  check: DoctorCheckItem;
  expanded: boolean;
  spanAll: boolean;
  busyActionId: string | null;
  onToggle: (id: string) => void;
  onAction: (action: DoctorAction, check: DoctorCheckItem) => void;
  onNavigateRoute: (route: string) => void;
  onInspectConfigLine: (line?: number, fieldPath?: string) => void;
}

function statusBadgeLabel(st: DoctorCheckStatus): string {
  if (st === "ok") return "正常";
  if (st === "warn") return "需关注";
  if (st === "err") return "异常";
  if (st === "scanning") return "检测中";
  return "待检测";
}

function statusTone(st: DoctorCheckStatus): "ok" | "warn" | "err" | "info" | "neutral" {
  if (st === "scanning") return "info";
  if (st === "pending") return "neutral";
  return st;
}

function renderStatusIcon(st: DoctorCheckStatus) {
  if (st === "ok") return <SysSuccessIcon size={16} aria-hidden="true" />;
  if (st === "warn") return <SysWarnIcon size={16} aria-hidden="true" />;
  if (st === "err") return <SysFailIcon size={16} aria-hidden="true" />;
  if (st === "scanning") return <CtrlSpinnerIcon size={16} className={s.spinning} aria-hidden="true" />;
  return <SysClockIcon size={16} aria-hidden="true" />;
}

function renderActionIcon(icon: DoctorAction["icon"]) {
  if (icon === "file") return <DocFileIcon size={12} aria-hidden="true" />;
  if (icon === "folder") return <DocFolderOpenIcon size={12} aria-hidden="true" />;
  if (icon === "refresh") return <ImRefreshIcon size={12} aria-hidden="true" />;
  return <CtrlArrowRightIcon size={12} aria-hidden="true" />;
}

function severityLabel(severity: ConfigIssueItem["severity"]): string {
  if (severity === "error") return "错误";
  if (severity === "warning") return "警告";
  return "提示";
}

function severityTone(severity: ConfigIssueItem["severity"]): "err" | "warn" | "info" {
  if (severity === "error") return "err";
  if (severity === "warning") return "warn";
  return "info";
}

export function DoctorCheckRow({
  check,
  expanded,
  spanAll,
  busyActionId,
  onToggle,
  onAction,
  onNavigateRoute,
  onInspectConfigLine,
}: DoctorCheckRowProps) {
  const tone = statusTone(check.status);

  return (
    <div
      className={rowStyles.checkItem}
      data-id={check.id}
      data-testid={`doctor-check-${check.id}`}
      data-tone={tone}
      data-expanded={expanded ? "true" : "false"}
      data-span-all={spanAll ? "true" : undefined}
    >
      <button
        type="button"
        className={rowStyles.checkRowBtn}
        aria-expanded={expanded}
        onClick={() => onToggle(check.id)}
      >
        <div className={rowStyles.checkRowLeft}>
          <span className={rowStyles.checkStatusIcon} data-tone={tone} aria-hidden="true">
            {renderStatusIcon(check.status)}
          </span>
          <div className={rowStyles.checkMainText}>
            <span className={rowStyles.checkName}>{check.name}</span>
            <span className={rowStyles.checkSummary}>{check.summary}</span>
          </div>
        </div>
        <div className={rowStyles.checkRowRight}>
          <span className={s.badge} data-tone={tone}>
            {statusBadgeLabel(check.status)}
          </span>
          <span className={rowStyles.chevron} aria-hidden="true">
            <CtrlChevronDownIcon size={12} />
          </span>
        </div>
      </button>

      {expanded && (
        <div className={rowStyles.checkDetail}>
          <p className={rowStyles.detailReason}>
            {check.status === "scanning"
              ? "正在向本地运行时与内核发起探测请求，请稍候。"
              : check.status === "pending"
                ? "将在前面项目完成后自动开始检测。"
                : check.detail}
          </p>

          {check.configIssues && check.configIssues.length > 0 && check.status !== "scanning" && (
            <div className={rowStyles.issuesList} data-testid="doctor-config-issues-list">
              {check.configIssues.map((issue) => {
                const target = resolveConfigIssueTarget(issue);
                return (
                  <div
                    key={issue.id}
                    className={rowStyles.issueCard}
                    data-severity={issue.severity}
                    data-testid={`doctor-config-issue-${issue.id}`}
                  >
                    <div className={rowStyles.issueTop}>
                      <div className={rowStyles.issueMeta}>
                        <span className={s.badge} data-tone={severityTone(issue.severity)}>
                          {severityLabel(issue.severity)}
                        </span>
                        {issue.fieldPath && (
                          <span className={rowStyles.issueLocTag} title={`字段路径：${issue.fieldPath}`}>
                            {issue.fieldPath}
                          </span>
                        )}
                        {typeof issue.line === "number" && (
                          <span className={rowStyles.issueLocTag}>第 {issue.line} 行</span>
                        )}
                      </div>
                      <div className={rowStyles.issueMeta}>
                        {typeof issue.line === "number" && (
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            onClick={() => onInspectConfigLine(issue.line, issue.fieldPath)}
                          >
                            定位行号
                          </Button>
                        )}
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => onNavigateRoute(target.path)}
                        >
                          {target.label}
                        </Button>
                      </div>
                    </div>
                    <p className={rowStyles.issueMessage}>{redactDiagnosticText(issue.message)}</p>
                    {issue.hint && (
                      <p className={rowStyles.issueHint}>建议：{redactDiagnosticText(issue.hint)}</p>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {check.kv.length > 0 && check.status !== "scanning" && (
            <div className={rowStyles.detailKvBox}>
              {check.kv.map((entry) => (
                <div
                  key={`${entry.key}-${entry.value}`}
                  className={rowStyles.detailKvItem}
                  data-wide={entry.wide ? "true" : undefined}
                >
                  <span className={rowStyles.detailKvKey}>{entry.key}</span>
                  <span className={rowStyles.detailKvVal} data-mono={entry.mono ? "true" : undefined}>
                    {entry.value}
                  </span>
                </div>
              ))}
            </div>
          )}

          {check.actions.length > 0 && check.status !== "scanning" && (
            <div className={rowStyles.detailActions}>
              {check.actions.map((action, idx) => {
                const actionKey = `${check.id}:${action.id}:${action.route ?? idx}`;
                const isBusy = busyActionId === action.id || busyActionId === actionKey;
                return (
                  <Button
                    key={actionKey}
                    type="button"
                    variant={action.kind === "solid" ? "solid" : "outline"}
                    tone={action.kind === "solid" ? "accent" : "neutral"}
                    size="sm"
                    loading={isBusy}
                    leadingIcon={!isBusy ? renderActionIcon(action.icon) : undefined}
                    onClick={() => onAction(action, check)}
                  >
                    {action.label}
                  </Button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
