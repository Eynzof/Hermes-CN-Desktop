import { openExternalUrl } from "@/lib/external-links";
import { formatOperationError } from "@/lib/error-normalizer";
import { useAboutConfig } from "@/hooks/use-about-config";
import { BUNDLED_ABOUT_CONFIG, sanitizeHttpsUrl } from "@/lib/about-config";
import { canGiveFeedback } from "@/lib/feedback";
import { openFeedback } from "@/stores/feedback";
import { useMemo, useState } from "react";
import { DocBundleIcon, DocFolderOpenIcon, SysDebugIcon } from "@hermes/icons";
import { Button, LoadingIndicator } from "@hermes/shared-ui";
import { debugBus } from "@/lib/debug-bus";
import { BUILD_COMMIT, BUILD_DATE, DESKTOP_VERSION } from "@/lib/build-info";
import { runtime } from "@/lib/runtime";
import { DiagnosticsTabs } from "@/components/app-shell/advanced-hub-tabs";
import { TopBar } from "@/components/top-bar/top-bar";
import { DebugSection } from "./settings-debug-section";
import ds from "./debug.module.css";
import s from "./settings.module.css";

type ExportState =
  | { tone: "normal" | "error"; message: string }
  | null;

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function buildRendererDiagnostics(): Record<string, unknown> {
  return {
    generatedAt: new Date().toISOString(),
    location: typeof window !== "undefined" ? window.location.href : null,
    userAgent: typeof navigator !== "undefined" ? navigator.userAgent : null,
    platform: runtime.platform,
    hermesRuntime: typeof window !== "undefined" ? window.__HERMES_RUNTIME__ ?? null : null,
    bridge: typeof window !== "undefined" ? {
      windowType: window.hermesDesktop?.windowType ?? null,
      hasExportDebugBundle: Boolean(window.hermesDesktop?.exportDebugBundle),
      hasRequest: Boolean(window.hermesDesktop?.request),
      hasRuntimeInfo: Boolean(window.hermesDesktop?.getRuntimeInfo),
    } : null,
    build: {
      version: DESKTOP_VERSION,
      commit: BUILD_COMMIT,
      date: BUILD_DATE,
    },
    viewport: typeof window !== "undefined" ? {
      width: window.innerWidth,
      height: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio,
    } : null,
    debugEntries: debugBus.snapshot().length,
  };
}

export function DebugRoute({ showHubTabs = true }: { showHubTabs?: boolean } = {}) {
  const about = useAboutConfig();
  const developerUrl = sanitizeHttpsUrl(about.community.feedbackLinks[0]?.href)
    ?? BUNDLED_ABOUT_CONFIG.community.feedbackLinks[0].href;
  const [exporting, setExporting] = useState(false);
  const [exportState, setExportState] = useState<ExportState>(null);
  const canExport = typeof window !== "undefined" && Boolean(window.hermesDesktop?.exportDebugBundle);

  const exportSubText = useMemo(() => {
    if (canExport) {
      return "会打包运行日志与基础配置、桌面端内核诊断、已脱敏的配置摘要，以及 HERMES_HOME 和网关的日志文件；导出前已自动隐藏隐私信息（密钥凭据、邮箱、用户主目录用户名与外部 URL 查询参数）。导出后会自动打开 zip 所在的文件夹。";
    }
    return "当前不在 Hermes 桌面端中，无法生成本地诊断包。";
  }, [canExport]);

  const handleExport = async () => {
    if (!window.hermesDesktop?.exportDebugBundle) return;
    setExporting(true);
    setExportState(null);
    try {
      const result = await window.hermesDesktop.exportDebugBundle({
        frontendDebug: debugBus.snapshot(),
        rendererDiagnostics: buildRendererDiagnostics(),
      });
      const warningText = result.warnings.length > 0 ? `，另有 ${result.warnings.length} 条提示` : "";
      setExportState({
        tone: "normal",
        message: `已导出诊断包（${formatBytes(result.sizeBytes)}，共 ${result.includedFiles} 个文件${warningText}），已打开所在文件夹：${result.zipPath}`,
      });
    } catch (err) {
      setExportState({
        tone: "error",
        message: formatOperationError(err, "导出诊断包"),
      });
    } finally {
      setExporting(false);
    }
  };

  return (
    <main className={ds.page} data-testid="debug-route">
      <TopBar
        title="调试与排障"
        sub="前端事件、REST 和网关请求失败、控制台错误与未捕获异常。"
      />
      {showHubTabs ? <DiagnosticsTabs active="debug" /> : null}
      <div className={ds.body}>
        <div className={ds.content}>
          <div className={`${s.aboutHero} ${ds.heroCard}`}>
            <div className={s.aboutHeroMark}><SysDebugIcon size={24} /></div>
            <div className={s.aboutHeroBody}>
              <div className={s.aboutEyebrow}>Hermes Agent 中文社区桌面版排障包</div>
              <h3>一键导出诊断包</h3>
              <p>{exportSubText}</p>
              {exportState && (
                <div className={s.runtimeMessage} data-tone={exportState.tone === "error" ? "error" : undefined}>
                  {exportState.message}
                </div>
              )}
            </div>
            <div className={s.debugHeroActions} data-debug-hero-actions="true">
              <div className={s.debugHeroButtonRow}>
                {canGiveFeedback() && (
                  <Button variant="solid" tone="accent" onClick={() => openFeedback()}>应用内反馈与诊断上报</Button>
                )}
                <Button
                  variant={canGiveFeedback() ? "outline" : "solid"}
                  tone={canGiveFeedback() ? "neutral" : "accent"}
                  onClick={handleExport}
                  disabled={!canExport || exporting}
                >
                  {exporting ? <LoadingIndicator size="xs" /> : <DocBundleIcon size={12} />}
                  导出诊断包
                </Button>
              </div>
              <div className={s.debugHeroMetaRow}>
                <Button
                  variant="plain"
                  className={s.debugHeroMetaLink}
                  title="可将已脱敏的诊断信息交给你的 AI 助手，代为向 GitHub 仓库提交 Issue"
                  onClick={() => void openExternalUrl(developerUrl)}
                >
                  让你的 AI 向 GitHub 仓库上报 Issue ↗
                </Button>
                <span className={s.debugHeroMetaDot} aria-hidden="true">·</span>
                <span className={s.debugHeroMetaHint}><DocFolderOpenIcon size={12} /> 导出后自动打开文件夹</span>
              </div>
            </div>
          </div>
          <DebugSection showHeading={false} fillHeight />
        </div>
      </div>
    </main>
  );
}
