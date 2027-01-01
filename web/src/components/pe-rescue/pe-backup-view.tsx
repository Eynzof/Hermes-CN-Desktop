import { useState } from "react";
import { DocDownloadIcon, DocFolderOpenIcon } from "@hermes/icons";
import type { BackupExportResult } from "@hermes/protocol";
import { Button } from "@hermes/shared-ui";
import { formatOperationError } from "@/lib/error-normalizer";
import { runtime } from "@/lib/runtime";
import { exportWarning, exportWithUiSettings } from "@/lib/backup-export";
import s from "./pe-rescue.module.css";

function formatBytes(value: number | undefined): string {
  if (value == null) return "—";
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

function parentDirectory(path: string | undefined): string | undefined {
  const trimmed = path?.trim();
  if (!trimmed) return undefined;
  const normalized = trimmed.replace(/[\\/]+$/, "");
  const slash = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
  if (slash <= 0) return undefined;
  return normalized.slice(0, slash);
}

export function PeBackupView() {
  const [exporting, setExporting] = useState(false);
  const [result, setResult] = useState<BackupExportResult | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "warn"; text: string } | null>(null);

  const attached = runtime.isAttached();

  async function handleExport() {
    const exporter = window.hermesDesktop?.exportProfileBackup;
    if (!exporter) {
      setNotice({ tone: "warn", text: "导出数据备份仅在桌面端可用。" });
      return;
    }
    setExporting(true);
    setNotice(null);
    try {
      setResult(null);
      const exported = await exportWithUiSettings(exporter);
      setResult(exported);
      if (exported.canceled) {
        setNotice({ tone: "ok", text: "已取消导出。" });
        return;
      }
      if (!exported.ok) {
        setNotice({ tone: "warn", text: "导出数据备份未完成，请重试。" });
        return;
      }
      const dir = parentDirectory(exported.backupPath);
      if (dir && window.hermesDesktop?.openWorkspacePath) {
        await window.hermesDesktop.openWorkspacePath({ path: dir }).catch(() => {});
      }
      const warning = exportWarning(exported);
      setNotice(warning
        ? { tone: "warn", text: warning }
        : { tone: "ok", text: "当前档案的离线备份已保存。" });
    } catch (error) {
      setNotice({ tone: "warn", text: formatOperationError(error, "导出数据备份") });
    } finally {
      setExporting(false);
    }
  }

  async function handleOpenFolder() {
    const dir = parentDirectory(result?.backupPath) ?? result?.backupPath;
    if (!dir || !window.hermesDesktop?.openWorkspacePath) return;
    await window.hermesDesktop.openWorkspacePath({ path: dir }).catch(() => {});
  }

  return (
    <main className={s.canvas}>
      <div className={s.column}>
        <header className={s.hero}>
          <div className={s.heroTagRow}>
            <span className={`${s.pill} ${s.pillOk}`}>
              <span className={`${s.dot} ${s.dotOk}`} aria-hidden="true" />
              <span>离线安全备份 · 不改动现有数据</span>
            </span>
          </div>
          <h1 className={s.heroTitle}>数据备份</h1>
          <p className={s.heroSubtitle}>
            即使 Hermes 暂时无法打开，也能导出当前档案中可读取的对话、记忆、技能和设置。
          </p>
        </header>

        <section className={`${s.card} ${s.cardPrimary}`} aria-label="离线导出当前档案备份">
          <span className={s.cardKicker}>离线导出</span>
          <h2 className={s.cardTitle}>导出当前档案</h2>
          <p className={s.cardDesc}>
            备份压缩包包含个人配置、模型密钥与历史对话，请妥善保存在本地安全位置，不要随意分享给他人。
          </p>

          {attached ? (
            <div className={`${s.notice} ${s.noticeWarn}`}>
              当前连接方式为外部 Hermes，桌面端仅支持对内置内核档案执行离线备份。
            </div>
          ) : (
            <div className={s.cardActions}>
              <Button
                variant="solid"
                tone="accent"
                size="lg"
                loading={exporting}
                leadingIcon={<DocDownloadIcon size={16} aria-hidden="true" />}
                onClick={() => void handleExport()}
              >
                导出当前档案备份
              </Button>
            </div>
          )}

          {notice && (
            <div
              role={notice.tone === "warn" ? "alert" : "status"}
              className={`${s.notice} ${notice.tone === "ok" ? s.noticeOk : s.noticeWarn}`}
            >
              {notice.text}
            </div>
          )}

          {result?.ok && (
            <div className={s.backupMeta}>
              {result.warnings.length > 0 && (
                <ul className={s.backupWarnings}>
                  {result.warnings.map((warning) => <li key={warning}>{warning}</li>)}
                </ul>
              )}
              <div className={s.backupRow}>
                <span>包含文件数</span>
                <span>{result.fileCount.toLocaleString()} 个 · {formatBytes(result.totalBytes)}</span>
              </div>
              {result.backupPath && (
                <div className={s.backupRow}>
                  <span>保存位置</span>
                  <span className={s.backupPath}>{result.backupPath}</span>
                </div>
              )}
              {result.backupPath && (
                <div>
                  <Button
                    variant="outline"
                    size="sm"
                    leadingIcon={<DocFolderOpenIcon size={12} aria-hidden="true" />}
                    onClick={() => void handleOpenFolder()}
                  >
                    打开所在文件夹
                  </Button>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
