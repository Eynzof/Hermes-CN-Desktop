import { DocDownloadIcon, DocFolderOpenIcon, NavExternalIcon } from "@hermes/icons";
import type { ArtifactSandboxInfo } from "@hermes/protocol";
import {
  hasRevealInFileManagerBridge,
  isSafeBrowserArtifactUrl,
  openArtifactUrlInBrowser,
  revealArtifactInFileManager,
} from "@/hooks/use-artifacts";
import { formatOperationError } from "@/lib/error-normalizer";
import s from "./artifacts.module.css";

export interface PdfRendererProps {
  title: string;
  streamUrl: string | null;
  filePath?: string | null;
  sandboxInfo?: ArtifactSandboxInfo | null;
  showSubToolbar?: boolean;
  unavailableMessage?: string;
  onSaveAs?: () => void;
  onNotice?: (tone: "ok" | "error" | "info", message: string) => void;
}

export function PdfRenderer({
  title,
  streamUrl,
  filePath,
  sandboxInfo,
  showSubToolbar = true,
  unavailableMessage,
  onSaveAs,
  onNotice,
}: PdfRendererProps) {
  const canReveal = Boolean(filePath && hasRevealInFileManagerBridge());
  const canOpenSystem = Boolean(streamUrl && sandboxInfo && isSafeBrowserArtifactUrl(streamUrl));

  const handleOpenSystem = async () => {
    if (!streamUrl) return;
    try {
      await openArtifactUrlInBrowser(streamUrl);
    } catch (error) {
      onNotice?.("error", formatOperationError(error, "在系统浏览器中打开 PDF"));
    }
  };

  const handleReveal = async () => {
    if (!filePath) return;
    try {
      await revealArtifactInFileManager(filePath);
    } catch (error) {
      onNotice?.("error", formatOperationError(error, "在文件管理器中显示 PDF"));
    }
  };

  return (
    <>
      {showSubToolbar ? (
        <div className={s.subToolbar}>
          <div className={s.actionGroup}>
            <span className={s.assetBadge}>PDF</span>
          </div>
          <div className={s.actionGroup}>
            {onSaveAs ? (
              <button type="button" className={s.actionBtn} onClick={onSaveAs}>
                <DocDownloadIcon size={12} aria-hidden="true" />
                另存为
              </button>
            ) : null}
            {canOpenSystem ? (
              <button
                type="button"
                className={s.actionBtn}
                onClick={() => void handleOpenSystem()}
              >
                <NavExternalIcon size={12} aria-hidden="true" />
                系统打开
              </button>
            ) : null}
            {canReveal ? (
              <button
                type="button"
                className={s.actionBtn}
                onClick={() => void handleReveal()}
              >
                <DocFolderOpenIcon size={12} aria-hidden="true" />
                打开所在文件夹
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {streamUrl ? (
        <iframe
          className={s.pdfFrame}
          data-testid="artifact-pdf-iframe"
          title={title}
          src={streamUrl}
          referrerPolicy="no-referrer"
        />
      ) : (
        <div className={s.emptyState}>
          <div>{unavailableMessage || "当前环境暂无法直接预览 PDF，请点击「另存为」或「打开所在文件夹」查看。"}</div>
        </div>
      )}
    </>
  );
}
