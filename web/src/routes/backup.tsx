import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useSetAtom } from "jotai";
import { AlertTriangle, Archive, CheckCircle2, Download, FolderOpen, Upload } from "lucide-react";
import type { BackupExportResult, BackupImportResult } from "@hermes/protocol";
import { Alert, Button } from "@hermes/shared-ui";
import { runtime } from "@/lib/runtime";
import { forceExistingGatewayReconnect } from "@/lib/gateway-client";
import { reloadUiStore } from "@/lib/ui-store";
import { resetGatewaySessionsAtom } from "@/stores/chat";
import { assertCompatible, verifyBackendVersion } from "@/lib/version-check";
import { activeProfileAtom, profileSwitchingAtom } from "@/stores/ui";
import { SectionShell } from "./section-shell";
import { SettingsHero } from "./settings-hero";
import settings from "./settings.module.css";
import s from "./config-migration.module.css";

function formatBytes(value: number | undefined): string {
  if (value == null) return "—";
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`;
  return `${(value / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

export function containingDirectory(path: string | undefined): string | undefined {
  const trimmed = path?.trim();
  if (!trimmed) return undefined;
  const normalized = trimmed.replace(/[\\/]+$/, "");
  const slash = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
  if (slash < 0) return undefined;
  if (slash === 0) return normalized.slice(0, 1);
  if (slash === 2 && /^[A-Za-z]:[\\/]/.test(normalized)) return normalized.slice(0, 3);
  return normalized.slice(0, slash);
}

async function openBackupDirectory(path: string | undefined): Promise<string | null> {
  const target = containingDirectory(path) ?? path;
  if (!target || !window.hermesDesktop?.openWorkspacePath) return null;
  const result = await window.hermesDesktop.openWorkspacePath({ path: target });
  if (result.ok) return null;
  return result.body || result.statusText || "无法打开文件夹";
}

export function BackupRoute() {
  const queryClient = useQueryClient();
  const resetGatewaySessions = useSetAtom(resetGatewaySessionsAtom);
  const setActiveProfile = useSetAtom(activeProfileAtom);
  const setSwitching = useSetAtom(profileSwitchingAtom);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [connectionWarning, setConnectionWarning] = useState("");
  const [lastExport, setLastExport] = useState<BackupExportResult | null>(null);
  const [lastImport, setLastImport] = useState<BackupImportResult | null>(null);

  const exportBackup = async () => {
    setExporting(true);
    setMessage("");
    setConnectionWarning("");
    setError("");
    setLastExport(null);
    setLastImport(null);
    try {
      const api = window.hermesDesktop?.exportProfileBackup;
      if (!api) throw new Error("当前环境不支持桌面端备份导出。请在 Tauri 桌面端中使用此功能。");
      const result = await api();
      setLastExport(result);
      if (result.canceled) {
        setMessage("已取消导出。");
        return;
      }
      if (!result.ok) throw new Error(result.error || "导出备份失败");
      const openError = await openBackupDirectory(result.backupPath);
      setMessage(
        openError
          ? `已导出当前档案 ${result.profileName ?? ""} 的备份压缩包，但自动打开文件夹失败：${openError}`
          : `已导出当前档案 ${result.profileName ?? ""} 的备份压缩包，并已打开所在文件夹。`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "导出备份失败");
    } finally {
      setExporting(false);
    }
  };

  const importBackup = async () => {
    setImporting(true);
    setMessage("");
    setConnectionWarning("");
    setError("");
    setLastImport(null);
    setLastExport(null);
    setSwitching({ active: true, targetName: "备份恢复" });
    try {
      const api = window.hermesDesktop?.importProfileBackup;
      if (!api) throw new Error("当前环境不支持桌面端备份导入。请在 Tauri 桌面端中使用此功能。");
      const result = await api();
      setLastImport(result);
      if (result.canceled) {
        setMessage("已取消导入。");
        return;
      }
      if (!result.ok && !result.recoveredPreviousProfile) throw new Error(result.error || "导入备份失败");
      const target = result.targetProfileName ?? "restored";
      setMessage(result.ok ? `已恢复到新档案 ${target}。` : `备份已保存为档案 ${target}。新档案未能启动，已恢复原档案。`);

      try {
        runtime.applyBackupImportResult(result);
        resetGatewaySessions();
        if (result.ok && result.targetProfileName) setActiveProfile(result.targetProfileName);
        const state = await verifyBackendVersion(result.apiBaseUrl, { connectionMode: runtime.getConnectionMode() });
        if (state.kind === "mismatch") {
          // The mismatch dialog initiates shutdown and throws to stop further requests.
          try { assertCompatible(); } catch { /* The native receipt is already recorded. */ }
          return;
        }
        if (state.kind !== "ok") {
          setConnectionWarning("暂时无法确认内核连接，请稍后检查内核状态。");
          return;
        }
        forceExistingGatewayReconnect(result.ok ? "backup-import" : "backup-import-recovery");
        if (result.ok) {
          await reloadUiStore();
          await queryClient.invalidateQueries();
        }
      } catch (err) {
        setConnectionWarning(err instanceof Error ? `刷新内核连接失败：${err.message}` : "刷新内核连接失败。");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "导入备份失败");
    } finally {
      setSwitching({ active: false });
      setImporting(false);
    }
  };

  const busy = exporting || importing;

  if (runtime.isAttached()) {
    return (
      <SectionShell title="备份恢复" sub="本机 Profile 备份仅适用于内置内核">
        <Alert tone="info" size="sm">
          当前正在使用外部 Hermes。桌面端不会把本机备份、文件选择或 Profile 重启操作施加到外部目标；请在目标 Hermes 所在机器上执行备份。
        </Alert>
      </SectionShell>
    );
  }

  return (
    <SectionShell title="备份恢复" sub="导出或导入当前 Hermes profile 的完整备份压缩包">
      <SettingsHero
        ok={!busy}
        icon={<Archive size={24} />}
        eyebrow="Hermes Agent 档案备份"
        title="当前桌面端内核档案备份与恢复"
        description="备份包会保存当前档案下的配置、密钥、技能、记忆、人格和会话历史。导入时不会覆盖现有档案，而是恢复成一个新档案并自动切换过去。"
        badge={<span className={settings.statusBadge} data-on={!busy}>{busy ? "处理中" : "就绪"}</span>}
      />

      <Alert tone="warning" size="sm">
        <AlertTriangle size={16} /> 备份文件可能包含 <code>.env</code>、OAuth 令牌、API Key 和聊天历史。请只保存在可信位置，不要直接发给他人。
      </Alert>

      <div className={s.actions}>
        <Button type="button" variant="solid" tone="accent" onClick={exportBackup} loading={exporting} disabled={importing} leadingIcon={<Download size={12} />}>
          导出当前档案备份
        </Button>
        <Button type="button" variant="outline" onClick={importBackup} loading={importing} disabled={exporting} leadingIcon={<Upload size={12} />}>
          导入备份压缩包
        </Button>
      </div>

      {message && <Alert tone={lastExport?.ok || lastImport?.ok ? "success" : "neutral"} size="sm">{message}</Alert>}
      {lastImport?.recoveredPreviousProfile && lastImport.error && <Alert tone="warning" size="sm">{lastImport.error}</Alert>}
      {connectionWarning && <Alert tone="warning" size="sm">{connectionWarning}</Alert>}
      {error && <Alert tone="danger" size="sm">{error}</Alert>}

      <section className={s.previewPanel}>
        <h3 className={s.previewTitle}>
          <Archive size={16} /> 备份策略
        </h3>
        <div className={s.entryList}>
          <div className={s.entryItem}>
            <span>导出范围</span>
            <span className={s.entryMeta}>当前 profile</span>
          </div>
          <div className={s.entryItem}>
            <span>包含内容</span>
            <span className={s.entryMeta}>配置 / 密钥 / 技能 / 记忆 / 人格 / 会话</span>
          </div>
          <div className={s.entryItem}>
            <span>导入方式</span>
            <span className={s.entryMeta}>恢复到新 profile 并切换</span>
          </div>
        </div>
      </section>

      {lastExport?.ok && (
        <section className={s.previewPanel}>
          <h3 className={s.previewTitle}>
            <CheckCircle2 size={16} /> 导出结果
          </h3>
          <div className={s.entryList}>
            <div className={s.entryItem}>
              <span>备份文件</span>
              <span className={s.entryMeta}>{lastExport.backupPath}</span>
            </div>
            <div className={s.entryItem}>
              <span>文件数量</span>
              <span className={s.entryMeta}>{lastExport.fileCount.toLocaleString()} 个</span>
            </div>
            <div className={s.entryItem}>
              <span>原始数据量</span>
              <span className={s.entryMeta}>{formatBytes(lastExport.totalBytes)}</span>
            </div>
          </div>
          {lastExport.warnings.length > 0 && (
            <ul className={s.warningList}>
              {lastExport.warnings.map((warning) => <li key={warning}>{warning}</li>)}
            </ul>
          )}
          <div className={s.actions}>
            <Button
              type="button"
              variant="outline"
              onClick={() => void openBackupDirectory(lastExport.backupPath)}
              disabled={!lastExport.backupPath || !window.hermesDesktop?.openWorkspacePath}
            >
              <FolderOpen size={12} />
              打开所在文件夹
            </Button>
          </div>
        </section>
      )}

      {lastImport && (lastImport.ok || lastImport.recoveredPreviousProfile) && (
        <section className={s.previewPanel}>
          <h3 className={s.previewTitle}>
            <CheckCircle2 size={16} /> 导入结果
          </h3>
          <div className={s.entryList}>
            <div className={s.entryItem}>
              <span>恢复到 profile</span>
              <span className={s.entryMeta}>{lastImport.targetProfileName}</span>
            </div>
            <div className={s.entryItem}>
              <span>导入文件</span>
              <span className={s.entryMeta}>{lastImport.fileCount.toLocaleString()} 个 · {formatBytes(lastImport.totalBytes)}</span>
            </div>
            <div className={s.entryItem}>
              <span>顶层内容</span>
              <span className={s.entryMeta}>{lastImport.importedEntries.join("、") || "—"}</span>
            </div>
          </div>
          {lastImport.warnings.length > 0 && (
            <ul className={s.warningList}>
              {lastImport.warnings.map((warning) => <li key={warning}>{warning}</li>)}
            </ul>
          )}
        </section>
      )}
    </SectionShell>
  );
}
