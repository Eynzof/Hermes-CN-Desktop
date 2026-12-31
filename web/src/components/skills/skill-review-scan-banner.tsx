import {
  ImRefreshIcon,
  SysFailIcon,
  SysInfoIcon,
  SysShieldAlertIcon,
  SysShieldOkIcon,
  SysWarnIcon,
} from "@hermes/icons";
import { Badge, Button } from "@hermes/shared-ui";
import {
  formatScanSeverityLabel,
  translateScanCategory,
  type SkillScanFinding,
  type SkillScanLoadState,
  type SkillScanReport,
} from "@/lib/skill-review";
import s from "./skill-review-modal.module.css";

export interface SkillReviewScanBannerProps {
  scan: SkillScanReport | null;
  scanState: SkillScanLoadState;
  scanError: string | null;
  hardBlocked: boolean;
  totalFiles: number;
  findingsExpanded: boolean;
  activeFindingId: string | null;
  busy: boolean;
  onRerunScan: () => void;
  onToggleExpanded: () => void;
  onSelectFinding: (finding: SkillScanFinding) => void;
}

export function SkillReviewScanBanner({
  scan,
  scanState,
  scanError,
  hardBlocked,
  totalFiles,
  findingsExpanded,
  activeFindingId,
  busy,
  onRerunScan,
  onToggleExpanded,
  onSelectFinding,
}: SkillReviewScanBannerProps) {
  const findings = scan?.findings ?? [];
  const isDangerousVerdict = scanState === "ready" && scan?.verdict === "dangerous";

  const bannerVerdictAttr =
    scanState === "loading"
      ? "loading"
      : scanState === "error"
        ? "error"
        : scanState === "unsupported"
          ? "unsupported"
          : isDangerousVerdict
            ? "dangerous"
            : scan?.verdict === "caution" || hardBlocked
              ? "caution"
              : scan?.verdict ?? "caution";

  const verdictLabel =
    scanState === "loading"
      ? "正在执行静态安全扫描…"
      : scanState === "error"
        ? "静态安全扫描失败"
        : scanState === "unsupported"
          ? "当前内核暂不支持安装前扫描"
          : isDangerousVerdict
            ? "高风险拦阻"
            : scan?.verdict === "caution" && hardBlocked
              ? "扫描结果：需留意（安全策略已拦阻）"
              : scan?.verdict === "caution"
                ? "扫描结果：需留意"
                : scan?.verdict === "safe" && hardBlocked
                  ? "静态安全扫描通过（安全策略已拦阻）"
                  : "静态安全扫描通过";

  const verdictCode =
    scanState === "ready" && scan ? scan.verdict.toUpperCase() : null;

  let verdictSummary = "";
  if (scanState === "loading") {
    verdictSummary = "正在隔离检查技能包结构、脚本命令与外联规则，扫描完成前已锁定安装。";
  } else if (scanState === "error") {
    verdictSummary = scanError || "未能完成静态安全扫描，请点击「重新扫描」重试。";
  } else if (scanState === "unsupported") {
    verdictSummary = "所连内核暂未开启安装前扫描接口，请先核对右侧源码后再确认安装。";
  } else if (scan) {
    if (scan.findings.length === 0) {
      verdictSummary = hardBlocked
        ? `已检查 ${totalFiles} 个文件，当前安全策略已拦阻操作${scan.policy_reason ? `（${scan.policy_reason}）` : ""}。`
        : `已检查 ${totalFiles} 个文件，未命中敏感读取、外部回传或系统配置改写规则。`;
    } else {
      const parts: string[] = [];
      if (scan.severity_counts.critical > 0) parts.push(`${scan.severity_counts.critical} 项严重风险`);
      if (scan.severity_counts.high > 0) parts.push(`${scan.severity_counts.high} 项高风险`);
      if (scan.severity_counts.medium > 0) parts.push(`${scan.severity_counts.medium} 项中风险`);
      if (scan.severity_counts.low > 0) parts.push(`${scan.severity_counts.low} 项低风险`);
      const prefix = parts.length > 0 ? `命中 ${parts.join("、")}` : `命中 ${scan.findings.length} 项提醒`;
      if (isDangerousVerdict) {
        verdictSummary = `${prefix}，存在高危安全特征，已由安全策略拦阻安装。`;
      } else if (hardBlocked) {
        verdictSummary = `${prefix}，当前安全策略已拦阻操作${scan.policy_reason ? `（${scan.policy_reason}）` : ""}。`;
      } else {
        verdictSummary = `${prefix}，请先点击明细定位核对对应源码后再决定是否安装。`;
      }
    }
  }

  return (
    <section
      className={s.scanBanner}
      data-verdict={bannerVerdictAttr}
      data-testid="skill-scan-banner"
      aria-label="静态安全扫描结论"
    >
      <div className={s.scanTop}>
        <div className={s.scanMain}>
          <span className={s.scanIcon} aria-hidden="true">
            {scanState === "loading" ? (
              <SysInfoIcon size={16} />
            ) : scanState === "error" ? (
              <SysFailIcon size={16} />
            ) : hardBlocked ? (
              <SysShieldAlertIcon size={16} />
            ) : scanState === "ready" && scan?.verdict === "safe" ? (
              <SysShieldOkIcon size={16} />
            ) : (
              <SysWarnIcon size={16} />
            )}
          </span>
          <span className={s.scanTitle}>{verdictLabel}</span>
          {verdictCode ? <span className={s.scanCode}>{verdictCode}</span> : null}
          <span className={s.scanSummary}>{verdictSummary}</span>
        </div>
        <div className={s.scanActions}>
          <Button
            type="button"
            variant="outline"
            size="xs"
            leadingIcon={<ImRefreshIcon size={12} />}
            loading={scanState === "loading"}
            disabled={busy || scanState === "loading"}
            onClick={onRerunScan}
          >
            重新扫描
          </Button>
          {findings.length > 0 ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={onToggleExpanded}
            >
              {findingsExpanded ? "收起明细" : `展开明细（${findings.length}）`}
            </Button>
          ) : null}
        </div>
      </div>

      {findings.length > 0 && findingsExpanded ? (
        <div className={s.findingsList} role="list" aria-label="安全扫描命中明细">
          {findings.map((finding) => {
            const isDanger =
              finding.severity === "critical" ||
              (finding.severity === "high" && isDangerousVerdict);
            return (
              <button
                key={finding.id}
                type="button"
                className={s.findingRow}
                role="listitem"
                data-active={activeFindingId === finding.id}
                onClick={() => onSelectFinding(finding)}
              >
                <Badge tone={isDanger ? "danger" : "warning"} variant="soft" size="sm">
                  {formatScanSeverityLabel(finding.severity)}
                </Badge>
                <span className={s.findingLoc}>
                  {finding.file}
                  {finding.line > 0 ? `:${finding.line}` : ""}
                </span>
                <span className={s.findingDesc}>
                  {translateScanCategory(finding.category)}：{finding.description}
                </span>
                <span className={s.findingJump}>定位源码 →</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}
