import type { BackupExportResult } from "@hermes/protocol";
import { flushUiStore } from "./ui-store";

const settingsWarning = "最新的界面设置未能保存，备份中可能缺少这些更改。";

export async function exportWithUiSettings(
  exportProfile: () => Promise<BackupExportResult>,
): Promise<BackupExportResult> {
  const saved = await flushUiStore().then(() => true, () => false);
  const result = await exportProfile();
  if (saved) return result;
  return { ...result, warnings: [settingsWarning, ...result.warnings] };
}

export function exportWarning(result: BackupExportResult): string | null {
  const omissions = result.omissions ?? [];
  if (result.completeness === "degraded" || omissions.length > 0) {
    if (!omissions.length) return "备份不完整。请查看下方说明，确认哪些数据可以恢复。";
    const isolated = omissions.filter((item) => item.disposition === "salvaged").length;
    const skipped = omissions.length - isolated;
    const counts = [
      isolated ? `已隔离 ${isolated} 个文件` : "",
      skipped ? `已跳过 ${skipped} 个文件` : "",
    ].filter(Boolean).join("，");
    return `备份不完整。${counts}，这些文件不会自动恢复。请保留原始数据。`;
  }
  return result.warnings.includes(settingsWarning) ? "备份已保存，部分界面设置可能未更新。" : null;
}
