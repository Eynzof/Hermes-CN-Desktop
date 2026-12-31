import {
  ChatCopyIcon,
  ChatStopIcon,
  CtrlCheckIcon,
  CtrlSpinnerIcon,
  ImRefreshIcon,
  SysFailIcon,
  SysShieldOkIcon,
  SysWarnIcon,
  UiEyeIcon,
} from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import type { CommunityDoctorModel } from "@/lib/community-doctor";
import s from "./community-doctor.module.css";

interface DoctorHeroProps {
  model: CommunityDoctorModel;
  activeProfile: string;
  coreVersion: string;
  lastCheckedAt: number | null;
  lastElapsedMs: number | null;
  wasCancelled: boolean;
  copied: boolean;
  onRunScan: () => void;
  onCancelScan: () => void;
  onCopySummary: () => void;
  onPreviewSummary: () => void;
}

function formatLastChecked(
  lastCheckedAt: number | null,
  lastElapsedMs: number | null,
  wasCancelled: boolean,
): string {
  if (wasCancelled) return "已取消（保留已检结果）";
  if (!lastCheckedAt) return "实时同步";
  const elapsed = lastElapsedMs ? `（${(lastElapsedMs / 1000).toFixed(1)} 秒）` : "";
  const diffSec = Math.max(0, Math.round((Date.now() - lastCheckedAt) / 1000));
  if (diffSec < 60) return `刚刚${elapsed}`;
  const mins = Math.floor(diffSec / 60);
  return `${mins} 分钟前${elapsed}`;
}

export function DoctorHero({
  model,
  activeProfile,
  coreVersion,
  lastCheckedAt,
  lastElapsedMs,
  wasCancelled,
  copied,
  onRunScan,
  onCancelScan,
  onCopySummary,
  onPreviewSummary,
}: DoctorHeroProps) {
  const { counts, isScanning, issueCount, doneCount, overallTone } = model;
  const activeCheck = model.checks.find((c) => c.status === "scanning");
  const pct = counts.total > 0 ? Math.round((doneCount / counts.total) * 100) : 0;

  let heroTitle: string;
  let heroSub: string;
  if (isScanning) {
    heroTitle = `正在执行一键体检（已完成 ${doneCount} / ${counts.total} 项）`;
    heroSub = activeCheck
      ? `正在检测「${activeCheck.name}」，扫描过程不会修改本地配置或中断当前对话。`
      : "正在汇总本机与内核检测结果…";
  } else if (counts.err > 0) {
    heroTitle =
      counts.warn > 0
        ? `发现 ${counts.err} 项异常，${counts.warn} 项需关注`
        : `发现 ${counts.err} 项异常`;
    heroSub = "下方已自动展开问题详情与修复入口，其余检查项运行正常。";
  } else if (counts.warn > 0) {
    heroTitle = `发现 ${counts.warn} 项需关注，核心服务正常`;
    heroSub = "不影响当前对话与基础功能，建议按需处理下方提醒项。";
  } else {
    heroTitle = "运行环境一切正常";
    heroSub = `全部 ${counts.total} 项检查均已通过，托管网关、模型通路、本地环境与配置文件均就绪。`;
  }

  const heroIcon = isScanning ? (
    <CtrlSpinnerIcon size={20} className={s.spinning} aria-hidden="true" />
  ) : overallTone === "err" ? (
    <SysFailIcon size={20} aria-hidden="true" />
  ) : overallTone === "warn" ? (
    <SysWarnIcon size={20} aria-hidden="true" />
  ) : (
    <SysShieldOkIcon size={20} aria-hidden="true" />
  );

  const coreLabel =
    coreVersion && coreVersion !== "—"
      ? coreVersion.startsWith("v")
        ? coreVersion
        : `v${coreVersion}`
      : "未连接";

  return (
    <section className={s.hero} data-tone={overallTone} data-testid="community-doctor-hero">
      <div className={s.heroTop}>
        <div className={s.heroMain}>
          <div className={s.heroIconWell} data-tone={overallTone} aria-hidden="true">
            {heroIcon}
          </div>
          <div className={s.heroCopy}>
            <div className={s.heroTitleRow}>
              <h2 className={s.heroTitle}>{heroTitle}</h2>
              {!isScanning && issueCount === 0 && (
                <span className={s.badge} data-tone="ok">
                  <span className={s.badgeDot} />
                  {counts.ok} / {counts.total} 正常
                </span>
              )}
            </div>
            <p className={s.heroSub}>{heroSub}</p>
          </div>
        </div>

        <div className={s.heroActions}>
          {isScanning ? (
            <Button
              variant="outline"
              size="md"
              type="button"
              onClick={onCancelScan}
              data-testid="doctor-cancel-scan"
              leadingIcon={<ChatStopIcon size={12} aria-hidden="true" />}
            >
              取消体检
            </Button>
          ) : (
            <Button
              variant="solid"
              tone="accent"
              size="md"
              type="button"
              onClick={onRunScan}
              data-testid="doctor-run-scan"
              leadingIcon={<ImRefreshIcon size={12} aria-hidden="true" />}
            >
              {issueCount > 0 ? "重新体检" : "一键体检"}
            </Button>
          )}
          <Button
            variant="outline"
            size="md"
            type="button"
            className={copied ? s.copiedBtn : undefined}
            onClick={onCopySummary}
            data-testid="doctor-copy-summary"
            leadingIcon={
              copied ? (
                <CtrlCheckIcon size={12} aria-hidden="true" />
              ) : (
                <ChatCopyIcon size={12} aria-hidden="true" />
              )
            }
          >
            {copied ? "已复制脱敏摘要" : "复制脱敏诊断摘要"}
          </Button>
          <Button
            variant="outline"
            size="md"
            type="button"
            onClick={onPreviewSummary}
            data-testid="doctor-preview-summary"
            leadingIcon={<UiEyeIcon size={12} aria-hidden="true" />}
          >
            预览摘要
          </Button>
        </div>
      </div>

      {isScanning ? (
        <div className={s.scanProgressWrap} data-testid="doctor-scan-progress">
          <div className={s.scanProgressMeta}>
            <span className={s.scanProgressCurrent}>
              <CtrlSpinnerIcon size={12} className={s.spinning} aria-hidden="true" />
              <span>当前项：{activeCheck ? activeCheck.name : "汇总结果"}</span>
            </span>
            <span className={s.scanProgressNum}>
              {pct}% · {doneCount} / {counts.total}
            </span>
          </div>
          <div
            className={s.scanProgressTrack}
            role="progressbar"
            aria-label="一键体检进度"
            aria-valuenow={doneCount}
            aria-valuemin={0}
            aria-valuemax={counts.total}
          >
            <div className={s.scanProgressFill} style={{ width: `${pct}%` }} />
          </div>
        </div>
      ) : (
        <div className={s.summaryStrip}>
          <div className={s.summaryCounters}>
            <span className={s.counterItem} data-testid="doctor-count-ok">
              <span className={s.counterDot} data-tone="ok" />
              正常 <strong>{counts.ok}</strong>
            </span>
            <span className={s.counterItem} data-testid="doctor-count-warn">
              <span className={s.counterDot} data-tone="warn" />
              需关注 <strong>{counts.warn}</strong>
            </span>
            <span className={s.counterItem} data-testid="doctor-count-err">
              <span className={s.counterDot} data-tone="err" />
              异常 <strong>{counts.err}</strong>
            </span>
          </div>
          <div className={s.summaryMetaRight}>
            <span>档案 {activeProfile}</span>
            <span className={s.metaSep} />
            <span>内核 {coreLabel}</span>
            <span className={s.metaSep} />
            <span>上次体检：{formatLastChecked(lastCheckedAt, lastElapsedMs, wasCancelled)}</span>
          </div>
        </div>
      )}
    </section>
  );
}
