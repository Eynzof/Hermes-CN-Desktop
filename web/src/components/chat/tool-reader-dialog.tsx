import { useMemo, useState } from "react";
import { CtrlCloseIcon } from "@hermes/icons";
import { Dialog } from "@hermes/shared-ui";
import { CopyButton } from "@/components/ui/copy-button";
import { MarkdownText } from "./markdown-renderer";
import type { ToolDetailBlock } from "./tool-detail";
import { ToolDiffStatsBadge, ToolDiffView } from "./tool-diff-view";
import s from "./tool-reader-dialog.module.css";

export type ToolReaderFormat = "diff" | "json" | "markdown" | "code";

const MARKDOWN_HINT_RE = /(?:^|\n)(?:#{1,6}\s+\S|```|\*\s+\S|-\s+\S|\d+\.\s+\S|\|.+\|)|\[[^\]]+\]\([^)]+\)/;
const MARKDOWN_TITLE_RE = /\.(?:md|mdx|markdown)(?:\s|$|\))/i;

export function detectToolReaderFormat(
  block: ToolDetailBlock,
  title?: string,
): {
  format: ToolReaderFormat;
  prettyText: string;
} {
  if (block.kind === "diff" && block.diffLines?.length) {
    return { format: "diff", prettyText: block.text };
  }
  const trimmed = block.text.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object") {
        return { format: "json", prettyText: JSON.stringify(parsed, null, 2) };
      }
    } catch {
      // Not valid JSON; fall through to markdown/code detection.
    }
  }
  const hasMarkdownTitle = Boolean(title && MARKDOWN_TITLE_RE.test(title.trim()));
  if (
    block.mono === false ||
    hasMarkdownTitle ||
    (block.mono === undefined && MARKDOWN_HINT_RE.test(block.text))
  ) {
    return { format: "markdown", prettyText: block.text };
  }
  return { format: "code", prettyText: block.text };
}

const FORMAT_LABELS: Record<ToolReaderFormat, string> = {
  diff: "Diff",
  json: "JSON",
  markdown: "Markdown",
  code: "文本",
};

export interface ToolReaderDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  block: ToolDetailBlock;
}

export function ToolReaderDialog({
  open,
  onOpenChange,
  title,
  block,
}: ToolReaderDialogProps) {
  const [viewMode, setViewMode] = useState<"formatted" | "raw">("formatted");
  const detected = useMemo(() => detectToolReaderFormat(block, title), [block, title]);
  const lines = useMemo(
    () => (viewMode === "formatted" ? detected.prettyText : block.text).split("\n"),
    [block.text, detected.prettyText, viewMode],
  );
  const copySource =
    viewMode === "formatted" && detected.format === "json"
      ? detected.prettyText
      : (block.copyText ?? block.text);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content
          className={s.dialogContent}
          size="lg"
          data-testid="tool-reader-dialog"
        >
          <Dialog.Header>
            <div className={s.headerLead}>
              <Dialog.Title className={s.title} title={title}>
                {title}
              </Dialog.Title>
              <span className={s.metaBadge}>{FORMAT_LABELS[detected.format]}</span>
              <span className={s.metaBadge}>{`共 ${lines.length} 行`}</span>
              {block.diffStats ? <ToolDiffStatsBadge stats={block.diffStats} /> : null}
            </div>
            <Dialog.Description className={s.srOnly}>
              工具输出放大阅读器，支持格式化与原文切换及一键复制。
            </Dialog.Description>
            <div className={s.headerActions}>
              <div className={s.modeGroup} role="group" aria-label="视图模式">
                <button
                  type="button"
                  className={s.modeBtn}
                  data-testid="tool-reader-mode-formatted"
                  aria-pressed={viewMode === "formatted"}
                  onClick={() => setViewMode("formatted")}
                >
                  格式化
                </button>
                <button
                  type="button"
                  className={s.modeBtn}
                  data-testid="tool-reader-mode-raw"
                  aria-pressed={viewMode === "raw"}
                  onClick={() => setViewMode("raw")}
                >
                  原文
                </button>
              </div>
              <CopyButton
                text={copySource}
                className={s.copyBtn}
                showStatusIcon={false}
                copiedLabel="已复制"
              >
                复制
              </CopyButton>
              <Dialog.Close asChild>
                <button type="button" className={s.closeBtn} aria-label="关闭">
                  <CtrlCloseIcon size={16} aria-hidden="true" />
                </button>
              </Dialog.Close>
            </div>
          </Dialog.Header>

          <Dialog.Body className={s.body}>
            {viewMode === "raw" ? (
              <pre className={s.rawPre} data-testid="tool-reader-raw">
                {block.text}
              </pre>
            ) : detected.format === "diff" && block.diffLines ? (
              <ToolDiffView lines={block.diffLines} unclamped showLineNumbers />
            ) : detected.format === "markdown" ? (
              <div className={s.markdownWrap} data-testid="tool-reader-markdown">
                <MarkdownText text={block.text} />
              </div>
            ) : (
              <div className={s.codeWrap} data-testid="tool-reader-formatted-code">
                {lines.map((line, index) => (
                  <div key={index} className={s.codeLine}>
                    <span className={s.lineNum} aria-hidden="true">
                      {index + 1}
                    </span>
                    <span className={s.lineText}>{line || " "}</span>
                  </div>
                ))}
              </div>
            )}
          </Dialog.Body>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
