import { useEffect, useMemo, useState } from "react";
import { SysLockIcon, SysWarnIcon } from "@hermes/icons";
import { LoadingState } from "@hermes/shared-ui";
import type { ReviewDiffPreview, ReviewFile } from "@/lib/runtime";
import { formatBytes } from "@/lib/preview-rail";
import {
  applyInlineEmphasis,
  buildSplitDiffRows,
  parseReviewUnifiedDiff,
  type InlineChangeRange,
} from "@/lib/review-diff";
import {
  highlightReviewLinesAsync,
  highlightReviewLinesSync,
  plainHighlightLines,
  reviewLanguageLabel,
  type ReviewHighlightedLine,
} from "@/lib/review-highlight";
import type { ReviewDiffMode } from "@/hooks/use-review";
import s from "./review-diff-view.module.css";

interface ReviewDiffViewProps {
  file: ReviewFile;
  diffPreview: ReviewDiffPreview | null;
  loading: boolean;
  diffMode: ReviewDiffMode;
  diffFullLoaded: boolean;
  onChangeDiffMode: (mode: ReviewDiffMode) => void;
  onLoadFullDiff: () => void;
}

function isRedundantGitHeader(content: string): boolean {
  return (
    content.startsWith("diff --git ") ||
    content.startsWith("index ") ||
    content.startsWith("--- ") ||
    content.startsWith("+++ ")
  );
}

export function ReviewDiffView({
  file,
  diffPreview,
  loading,
  diffMode,
  diffFullLoaded,
  onChangeDiffMode,
  onLoadFullDiff,
}: ReviewDiffViewProps) {
  const rawDiff = diffPreview?.diff ?? "";
  const parsedLines = useMemo(() => {
    const all = parseReviewUnifiedDiff(rawDiff);
    const hasCodeOrHunk = all.some((line) => line.kind !== "meta");
    if (!hasCodeOrHunk) return all;
    return all.filter((line) => !(line.kind === "meta" && isRedundantGitHeader(line.content)));
  }, [rawDiff]);
  const splitRows = useMemo(
    () => (diffMode === "split" ? buildSplitDiffRows(parsedLines) : []),
    [diffMode, parsedLines],
  );
  const codeLines = useMemo(() => parsedLines.map((line) => line.content), [parsedLines]);
  const langLabel = useMemo(() => reviewLanguageLabel(file.path), [file.path]);
  const highlightKey = `${file.path}\0${rawDiff}`;

  const [asyncHighlight, setAsyncHighlight] = useState<{
    key: string;
    lines: ReviewHighlightedLine[];
  } | null>(null);

  const syncHighlightedLines = useMemo(
    () => highlightReviewLinesSync(codeLines, file.path),
    [codeLines, file.path],
  );

  useEffect(() => {
    if (syncHighlightedLines) return;
    let cancelled = false;
    void highlightReviewLinesAsync(codeLines, file.path).then((result) => {
      if (!cancelled) {
        setAsyncHighlight({ key: highlightKey, lines: result });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [codeLines, file.path, highlightKey, syncHighlightedLines]);

  const highlightedLines = useMemo(() => {
    if (syncHighlightedLines) return syncHighlightedLines;
    if (asyncHighlight && asyncHighlight.key === highlightKey) {
      return asyncHighlight.lines;
    }
    return plainHighlightLines(codeLines);
  }, [asyncHighlight, codeLines, highlightKey, syncHighlightedLines]);

  const truncated = Boolean(diffPreview?.truncated);
  const isLockfile = diffPreview?.truncationReason === "lockfile";
  const hitHardLimit = truncated && diffFullLoaded;

  return (
    <div className={s.diffSection} data-testid="review-diff-view">
      <div className={s.diffHeader}>
        <div className={s.diffHeaderLeft}>
          <span className={s.diffPath} title={file.path}>
            {file.path}
          </span>
          {langLabel ? <span className={s.diffLang}>{langLabel}</span> : null}
        </div>
        <div className={s.diffModeSeg} role="tablist" aria-label="对比视图模式">
          <button
            type="button"
            role="tab"
            aria-selected={diffMode === "unified"}
            className={s.diffModeBtn}
            data-active={diffMode === "unified" ? "true" : undefined}
            onClick={() => onChangeDiffMode("unified")}
          >
            统一
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={diffMode === "split"}
            className={s.diffModeBtn}
            data-active={diffMode === "split" ? "true" : undefined}
            onClick={() => onChangeDiffMode("split")}
          >
            分栏
          </button>
        </div>
      </div>

      {truncated && diffPreview ? (
        <div
          className={s.truncationBanner}
          role="status"
          data-testid="review-diff-truncation-banner"
          data-reason={diffPreview.truncationReason ?? "size"}
        >
          <div className={s.truncationInfo}>
            <span className={s.truncationIcon} aria-hidden="true">
              {isLockfile ? <SysLockIcon size={12} /> : <SysWarnIcon size={12} />}
            </span>
            <span>
              {hitHardLimit
                ? `已达 2 MiB 完整预览上限（共 ${diffPreview.totalLines} 行，${formatBytes(diffPreview.totalBytes)}），仅展示前段内容。`
                : isLockfile
                  ? `锁文件已自动折叠（共 ${diffPreview.totalLines} 行，${formatBytes(diffPreview.totalBytes)}）`
                  : `差异较大已截断预览（共 ${diffPreview.totalLines} 行，${formatBytes(diffPreview.totalBytes)}）`}
            </span>
          </div>
          {!hitHardLimit ? (
            <button
              type="button"
              className={s.truncationBtn}
              data-testid="review-expand-diff-btn"
              disabled={loading}
              onClick={onLoadFullDiff}
            >
              展开完整补丁
            </button>
          ) : null}
        </div>
      ) : null}

      <div className={s.diffScroll}>
        {loading && parsedLines.length === 0 ? (
          <LoadingState variant="block" label="正在读取差异…" />
        ) : parsedLines.length === 0 ? (
          <div className={s.emptyState}>
            当前文件没有可展示的文本差异。
          </div>
        ) : diffMode === "split" ? (
          <div className={s.splitTable} data-testid="review-diff-split">
            <div className={s.splitHead}>
              <div className={s.splitColTitle}>修改前</div>
              <div className={s.splitColTitle}>修改后</div>
            </div>
            {splitRows.map((row, idx) => {
              if (row.type === "hunk") {
                return (
                  <div key={idx} className={s.uRow} data-kind="hunk">
                    {row.content}
                  </div>
                );
              }
              if (row.type === "meta") {
                return (
                  <div key={idx} className={s.uRow} data-kind="meta">
                    {row.content}
                  </div>
                );
              }
              return (
                <div key={idx} className={s.splitPair}>
                  <div className={`${s.splitCell} ${s.splitCellLeft}`} data-kind={row.left.kind}>
                    <span className={s.lineNum}>{row.left.lineNumber ?? ""}</span>
                    <span className={s.sign}>{row.left.kind === "del" ? "−" : ""}</span>
                    <span className={s.splitCode}>
                      {row.left.sourceIndex !== null ? (
                        <CodeTokens
                          segments={highlightedLines[row.left.sourceIndex] ?? []}
                          fallback={row.left.content}
                          emphasis={row.left.emphasis}
                          emphasisKind="del"
                        />
                      ) : (
                        " "
                      )}
                    </span>
                  </div>
                  <div className={s.splitCell} data-kind={row.right.kind}>
                    <span className={s.lineNum}>{row.right.lineNumber ?? ""}</span>
                    <span className={s.sign}>{row.right.kind === "add" ? "+" : ""}</span>
                    <span className={s.splitCode}>
                      {row.right.sourceIndex !== null ? (
                        <CodeTokens
                          segments={highlightedLines[row.right.sourceIndex] ?? []}
                          fallback={row.right.content}
                          emphasis={row.right.emphasis}
                          emphasisKind="add"
                        />
                      ) : (
                        " "
                      )}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div data-testid="review-diff-unified">
            {parsedLines.map((line, idx) => {
              if (line.kind === "hunk" || line.kind === "meta") {
                return (
                  <div key={idx} className={s.uRow} data-kind={line.kind}>
                    {line.content}
                  </div>
                );
              }
              return (
                <div key={idx} className={s.uRow} data-kind={line.kind}>
                  <span className={s.lineNum}>{line.oldLine ?? ""}</span>
                  <span className={s.lineNum}>{line.newLine ?? ""}</span>
                  <span className={s.sign}>
                    {line.kind === "add" ? "+" : line.kind === "del" ? "−" : ""}
                  </span>
                  <span className={s.diffCode}>
                    <CodeTokens
                      segments={highlightedLines[idx] ?? []}
                      fallback={line.content}
                      emphasis={line.emphasis}
                      emphasisKind={line.kind === "add" ? "add" : line.kind === "del" ? "del" : null}
                    />
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function CodeTokens({
  segments,
  fallback,
  emphasis,
  emphasisKind,
}: {
  segments: ReviewHighlightedLine;
  fallback: string;
  emphasis?: InlineChangeRange | null;
  emphasisKind: "add" | "del" | null;
}) {
  if (!fallback) return <>{" "}</>;
  const baseSegments = segments.length > 0 ? segments : [{ text: fallback, role: null }];
  const spans = emphasisKind ? applyInlineEmphasis(baseSegments, emphasis) : baseSegments.map((seg) => ({
    text: seg.text,
    role: seg.role,
    emphasized: false,
  }));

  return (
    <>
      {spans.map((span, idx) => {
        if (!span.role && !span.emphasized) {
          return <span key={idx}>{span.text}</span>;
        }
        return (
          <span
            key={idx}
            data-syn={span.role ?? undefined}
            data-emphasis={span.emphasized && emphasisKind ? emphasisKind : undefined}
          >
            {span.text}
          </span>
        );
      })}
    </>
  );
}
