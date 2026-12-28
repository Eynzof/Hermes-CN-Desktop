import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useSetAtom } from "jotai";
import {
  AiBackupIcon,
  DocDownloadIcon,
  DocFolderOpenIcon,
  DocUploadIcon,
  SysSuccessIcon,
  SysWarnIcon,
} from "@hermes/icons";
import type { BackupExportResult, BackupImportResult } from "@hermes/protocol";
import { Alert, Button } from "@hermes/shared-ui";
import { runtime } from "@/lib/runtime";
import { forceExistingGatewayReconnect } from "@/lib/gateway-client";
import { flushUiStore, reloadUiStore } from "@/lib/ui-store";
import { resetGatewaySessionsAtom } from "@/stores/chat";
import { assertCompatible, verifyBackendVersion } from "@/lib/version-check";
import { activeProfileAtom, profileSwitchingAtom } from "@/stores/ui";
import { BackupMigrationHubTabs } from "@/components/app-shell/config-hub-tabs";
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
      if (!api) throw new Error("导出备份只能在桌面端使用。");
      await flushUiStore();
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
          ? `已导出档案 ${result.profileName ?? ""} 的备份，但没能自动打开所在文件夹：${openError}`
          : `已导出档案 ${result.profileName ?? ""} 的备份，并打开了所在文件夹。`,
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
    try {
      const api = window.hermesDesktop?.importProfileBackup;
      if (!api) throw new Error("导入备份只能在桌面端使用。");
      const result = await api();
      setLastImport(result);
      if (result.canceled) {
        setMessage("已取消导入。");
        return;
      }
      if (!result.ok && !result.recoveredPreviousProfile) throw new Error(result.error || "导入备份失败");
      const target = result.targetProfileName ?? "restored";
      setMessage(result.ok ? `已恢复到新档案 ${target}。` : `备份已导入为档案 ${target}，但新档案没能启动，已切回原来的档案。`);

      // Native import owns the file picker and the offline restart transition.
      // Only block the UI once a restored or recovered profile needs reconnecting.
      setSwitching({ active: true, title: "正在重新连接内核…", body: "正在载入档案配置。" });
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
          setConnectionWarning("暂时无法确认内核是否连上，请稍后到“健康检查”查看。");
          return;
        }
        forceExistingGatewayReconnect(result.ok ? "backup-import" : "backup-import-recovery");
        if (result.ok) {
          await reloadUiStore();
          await queryClient.invalidateQueries();
        }
      } catch (err) {
        setConnectionWarning(err instanceof Error ? `重新连接内核失败：${err.message}` : "重新连接内核失败。");
      } finally {
        setSwitching({ active: false });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "导入备份失败");
    } finally {
      setImporting(false);
    }
  };

  const busy = exporting || importing;

  const webapp = runtime.isGatewayWebapp();
  if (webapp || runtime.isAttached()) {
    return (
      <SectionShell
        title="备份与迁移"
        sub="备份与恢复只适用于内置内核"
        tabs={<BackupMigrationHubTabs active="backup" />}
      >
        <Alert tone="info" size="sm">
          {webapp
            ? "备份与恢复仅在桌面端可用。请在桌面应用中打开“备份与迁移”。"
            : "当前正在使用外部 Hermes，桌面端无法替它备份或恢复。请到那台 Hermes 所在的机器上操作。"}
        </Alert>
      </SectionShell>
    );
  }

  return (
    <SectionShell
      title="备份与迁移"
      sub="把当前档案完整导出为压缩包，或从压缩包恢复"
      tabs={<BackupMigrationHubTabs active="backup" />}
    >
      <SettingsHero
        ok={!busy}
        icon={<AiBackupIcon size={24} />}
        eyebrow="Hermes Agent 档案备份"
        title="备份与恢复档案"
        description="备份会包含当前档案的配置、密钥、技能、记忆、人格和对话记录。导入时不会覆盖现有档案，而是恢复成一个新档案，并自动切换过去。"
        badge={<span className={settings.statusBadge} data-on={!busy}>{busy ? "处理中" : "就绪"}</span>}
      />

      <Alert tone="warning" size="sm" icon={<SysWarnIcon size={16} aria-hidden="true" />}>
        备份文件里可能有 <code>.env</code>、OAuth 令牌、API Key 和对话记录，请妥善保管，不要随便发给别人。
      </Alert>

      <div className={s.actions}>
        <Button type="button" variant="solid" tone="accent" onClick={exportBackup} loading={exporting} disabled={importing} leadingIcon={<DocDownloadIcon size={12} />}>
          导出当前档案备份
        </Button>
        <Button type="button" variant="outline" onClick={importBackup} loading={importing} disabled={exporting} leadingIcon={<DocUploadIcon size={12} />}>
          导入备份
        </Button>
      </div>

      {message && <Alert tone={lastExport?.ok || lastImport?.ok ? "success" : "neutral"} size="sm">{message}</Alert>}
      {lastImport?.recoveredPreviousProfile && lastImport.error && <Alert tone="warning" size="sm">{lastImport.error}</Alert>}
      {connectionWarning && <Alert tone="warning" size="sm">{connectionWarning}</Alert>}
      {error && <Alert tone="danger" size="sm">{error}</Alert>}

      <section className={s.previewPanel}>
        <h3 className={s.previewTitle}>
          <AiBackupIcon size={16} /> 备份说明
        </h3>
        <div className={s.entryList}>
          <div className={s.entryItem}>
            <span>导出范围</span>
            <span className={s.entryMeta}>当前档案</span>
          </div>
          <div className={s.entryItem}>
            <span>包含内容</span>
            <span className={s.entryMeta}>配置 / 密钥 / 技能 / 记忆 / 人格 / 对话</span>
          </div>
          <div className={s.entryItem}>
            <span>导入方式</span>
            <span className={s.entryMeta}>恢复为新档案并切换过去</span>
          </div>
        </div>
      </section>

      {lastExport?.ok && (
        <section className={s.previewPanel}>
          <h3 className={s.previewTitle}>
            <SysSuccessIcon size={16} /> 导出结果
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
              <span>原始大小</span>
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
              <DocFolderOpenIcon size={12} />
              打开所在文件夹
            </Button>
          </div>
        </section>
      )}

      {lastImport && (lastImport.ok || lastImport.recoveredPreviousProfile) && (
        <section className={s.previewPanel}>
          <h3 className={s.previewTitle}>
            <SysSuccessIcon size={16} /> 导入结果
          </h3>
          <div className={s.entryList}>
            <div className={s.entryItem}>
              <span>恢复到档案</span>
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
