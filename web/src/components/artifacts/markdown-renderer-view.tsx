import { useState } from "react";
import {
  ChatPrintIcon,
  DocDownloadIcon,
  DocFolderOpenIcon,
  DocMarkdownIcon,
} from "@hermes/icons";
import { Popover } from "@hermes/shared-ui";
import { MarkdownText } from "@/components/chat/markdown-renderer";
import {
  hasRevealInFileManagerBridge,
  revealArtifactInFileManager,
  saveArtifactTextExport,
  useArtifactCapabilities,
  useExportReport,
  useReportExportPreflight,
  type ReportExportFormat,
} from "@/hooks/use-artifacts";
import {
  describeReportExportUnavailableReason,
  sanitizeExportFilename,
} from "./artifact-meta";
import { classifyOperationError } from "@/lib/error-normalizer";
import s from "./artifacts.module.css";

export interface MarkdownRendererViewProps {
  title: string;
  markdown: string;
  filePath?: string | null;
  sessionId?: string | null;
  onNotice?: (tone: "ok" | "error" | "info", message: string) => void;
}

export function MarkdownRendererView({
  title,
  markdown,
  filePath,
  sessionId,
  onNotice,
}: MarkdownRendererViewProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [lastOutDir, setLastOutDir] = useState<string | null>(null);
  const capabilities = useArtifactCapabilities();
  const hasFilePath = Boolean(filePath?.trim());
  const canQueryServerExport = capabilities.reportExportSupported && hasFilePath;
  const preflight = useReportExportPreflight(filePath, sessionId, menuOpen && canQueryServerExport);
  const exportMutation = useExportReport();

  const docxState = preflight.data?.formats?.docx;
  const pdfState = preflight.data?.formats?.pdf;
  const docxAvailable = Boolean(canQueryServerExport && docxState?.available);
  const pdfServerAvailable = Boolean(canQueryServerExport && pdfState?.available);

  const docxReason = !capabilities.reportExportSupported
    ? "当前内核未启用报告导出能力，请升级内核或直接导出 Markdown"
    : !hasFilePath
      ? "DOCX 导出需要本机文件路径，可使用 Markdown 导出"
      : preflight.isLoading
        ? "正在检测文档导出环境…"
        : docxState?.available
          ? "使用本机文档环境生成 Word (.docx) 报告"
          : describeReportExportUnavailableReason(docxState?.reason);

  const pdfReason = !capabilities.reportExportSupported
    ? "当前内核未启用服务端 PDF 导出，可点击改用浏览器打印为 PDF"
    : !hasFilePath
      ? "未绑定本机路径，点击将使用浏览器打印为 PDF"
      : preflight.isLoading
        ? "正在检测文档导出环境…"
        : pdfState?.available
          ? "使用本机文档环境生成 PDF 报告"
          : `${describeReportExportUnavailableReason(pdfState?.reason)}（点击可改用打印为 PDF）`;

  const handleExportMd = async () => {
    setMenuOpen(false);
    try {
      const filename = sanitizeExportFilename(title, "md");
      const saved = await saveArtifactTextExport(filename, markdown, "text/markdown;charset=utf-8");
      if (saved) {
        onNotice?.("ok", `已导出 Markdown：${saved}`);
      }
    } catch (error) {
      onNotice?.(
        "error",
        classifyOperationError(error, { domain: "operation", action: "导出 Markdown" }).title,
      );
    }
  };

  const handleServerExport = async (format: ReportExportFormat) => {
    if (!filePath) return;
    setMenuOpen(false);
    try {
      const result = await exportMutation.mutateAsync({
        body: {
          path: filePath,
          content: markdown,
          formats: [format],
          session_id: sessionId ?? undefined,
        },
      });
      if (result.out_dir) {
        setLastOutDir(result.out_dir);
        onNotice?.("ok", `已导出 ${format.toUpperCase()} 至 ${result.out_dir}`);
      } else {
        onNotice?.("ok", `已导出 ${format.toUpperCase()} 报告`);
      }
    } catch (error) {
      onNotice?.(
        "error",
        classifyOperationError(error, {
          domain: "operation",
          action: `导出 ${format.toUpperCase()}`,
        }).title,
      );
    }
  };

  const handlePrintPdf = () => {
    setMenuOpen(false);
    if (typeof window.print === "function") {
      window.print();
      onNotice?.("info", "已打开打印窗口，可选择“另存为 PDF”。");
    }
  };

  return (
    <>
      <div className={s.subToolbar}>
        <div className={s.actionGroup}>
          <Popover.Root open={menuOpen} onOpenChange={setMenuOpen}>
            <Popover.Trigger asChild>
              <button
                type="button"
                className={s.actionBtn}
                disabled={exportMutation.isPending}
                data-testid="markdown-report-export-trigger"
              >
                <DocDownloadIcon size={12} aria-hidden="true" />
                {exportMutation.isPending ? "正在导出…" : "导出报告 (MD / DOCX / PDF)"}
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                className={s.exportPopover}
                align="start"
                side="bottom"
                onEscapeKeyDown={(event) => {
                  if (event.isComposing || event.keyCode === 229) {
                    event.preventDefault();
                  }
                }}
              >
                <button
                  type="button"
                  className={s.exportMenuItem}
                  onClick={() => void handleExportMd()}
                >
                  <span className={s.exportMenuTitle}>
                    <DocMarkdownIcon size={12} aria-hidden="true" />
                    导出 Markdown (.md)
                  </span>
                  <span className={s.exportMenuSub}>始终可用，保留完整 Markdown 与公式源码</span>
                </button>

                <button
                  type="button"
                  className={s.exportMenuItem}
                  disabled={!docxAvailable || exportMutation.isPending}
                  onClick={() => void handleServerExport("docx")}
                >
                  <span className={s.exportMenuTitle}>
                    <DocDownloadIcon size={12} aria-hidden="true" />
                    导出 Word (.docx)
                  </span>
                  <span className={s.exportMenuSub}>{docxReason}</span>
                </button>

                <button
                  type="button"
                  className={s.exportMenuItem}
                  disabled={exportMutation.isPending}
                  onClick={() =>
                    pdfServerAvailable ? void handleServerExport("pdf") : handlePrintPdf()
                  }
                >
                  <span className={s.exportMenuTitle}>
                    <ChatPrintIcon size={12} aria-hidden="true" />
                    {pdfServerAvailable ? "导出 PDF (.pdf)" : "打印 / 另存为 PDF"}
                  </span>
                  <span className={s.exportMenuSub}>{pdfReason}</span>
                </button>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>

          {lastOutDir && hasRevealInFileManagerBridge() ? (
            <button
              type="button"
              className={s.actionBtn}
              onClick={() => void revealArtifactInFileManager(lastOutDir)}
            >
              <DocFolderOpenIcon size={12} aria-hidden="true" />
              显示导出目录
            </button>
          ) : null}
        </div>
      </div>

      <div className={s.markdownScroll}>
        <MarkdownText text={markdown} />
      </div>
    </>
  );
}
