import type { ExportSessionJsonResult } from "@hermes/protocol";
import { emitFileExportSaved, saveTextExport } from "@/lib/file-export";
import { fetchJSON } from "@/lib/transport";
import { recordFeatureUsed } from "@/lib/telemetry-features";

export interface SessionExportOutcome extends ExportSessionJsonResult {
  fileName: string;
}

function sessionExportPath(sessionId: string, profile?: string | null): string {
  const path = `/api/sessions/${encodeURIComponent(sessionId)}/export`;
  const cleanProfile = profile?.trim();
  return cleanProfile ? `${path}?profile=${encodeURIComponent(cleanProfile)}` : path;
}

export function sessionExportFileName(sessionId: string): string {
  const safeId = sessionId.trim().replace(/[^a-zA-Z0-9._-]+/g, "_") || "export";
  return `session-${safeId}.json`;
}

export async function exportSessionJson(
  sessionId: string,
  profile?: string | null,
): Promise<SessionExportOutcome> {
  const data = await fetchJSON<unknown>(sessionExportPath(sessionId, profile));
  const content = `${JSON.stringify(data, null, 2)}\n`;
  const fileName = sessionExportFileName(sessionId);
  const desktop = typeof window !== "undefined" ? window.hermesDesktop : undefined;
  const nativeExport = desktop?.exportSessionJson;

  if (nativeExport) {
    const result = await nativeExport({ fileName, content });
    if (!result.ok && !result.canceled) {
      throw new Error(result.error || "无法写入对话导出文件");
    }
    if (result.ok && !result.canceled) {
      recordFeatureUsed("chat_export");
      emitFileExportSaved({ mode: "desktop", fileName, savedPath: result.path ?? fileName });
    }
    return { ...result, fileName };
  }

  const hasNativeArtifactExport = typeof desktop?.saveArtifactExport === "function";
  const saved = await saveTextExport(fileName, content, "application/json;charset=utf-8");
  if (saved === null) {
    return { ok: false, canceled: true, bytes: 0, fileName };
  }
  recordFeatureUsed("chat_export");
  return {
    ok: true,
    canceled: false,
    bytes: new TextEncoder().encode(content).byteLength,
    ...(hasNativeArtifactExport ? { path: saved } : {}),
    fileName,
  };
}
