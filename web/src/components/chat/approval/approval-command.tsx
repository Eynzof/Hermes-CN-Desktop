import { Fragment, useEffect, useMemo, useState } from "react";
import { Collapsible, CollapsibleChevron } from "@/components/ui/collapsible";
import {
  highlightShellCommandSync,
  loadShellCommandParsers,
  plainCodeToLines,
  type HighlightedLine,
} from "../code-highlight";
import s from "./approval-card.module.css";

export const COMMAND_COLLAPSE_LINE_THRESHOLD = 12;
export const COMMAND_COLLAPSE_CHAR_THRESHOLD = 700;
export const COMMAND_COLLAPSED_PREVIEW_LINES = 8;
const COMMAND_COLLAPSED_CHAR_PREVIEW = 480;

export function normalizeApprovalCommand(command: string): string {
  const normalized = command.replace(/\r\n/g, "\n");
  return normalized.endsWith("\n") && normalized.length > 1
    ? normalized.slice(0, -1)
    : normalized;
}

function sliceLinesToCharLimit(lines: HighlightedLine[], maxChars: number): HighlightedLine[] {
  const out: HighlightedLine[] = [];
  let remaining = maxChars;

  for (let i = 0; i < lines.length && remaining > 0; i += 1) {
    const line = lines[i];
    const nextLine: HighlightedLine = [];
    for (const seg of line) {
      if (remaining <= 0) break;
      if (seg.content.length <= remaining) {
        nextLine.push(seg);
        remaining -= seg.content.length;
      } else {
        nextLine.push({ content: seg.content.slice(0, remaining), role: seg.role });
        remaining = 0;
      }
    }
    out.push(nextLine);
    if (remaining > 0 && i < lines.length - 1) {
      remaining -= 1;
    }
  }

  return out;
}

function renderHighlightedLines(
  lines: HighlightedLine[],
  keyOffset: number,
  trailingNewline: boolean,
) {
  return lines.map((line, index) => {
    const isLast = index === lines.length - 1;
    return (
      <Fragment key={keyOffset + index}>
        {line.map((seg, segIndex) =>
          seg.role ? (
            <span key={segIndex} data-syn={seg.role}>
              {seg.content}
            </span>
          ) : (
            <Fragment key={segIndex}>{seg.content}</Fragment>
          ),
        )}
        {!isLast || trailingNewline ? "\n" : null}
      </Fragment>
    );
  });
}

export interface ApprovalCommandViewProps {
  command: string;
  collapseLineThreshold?: number;
  collapseCharThreshold?: number;
}

export function ApprovalCommandView({
  command,
  collapseLineThreshold = COMMAND_COLLAPSE_LINE_THRESHOLD,
  collapseCharThreshold = COMMAND_COLLAPSE_CHAR_THRESHOLD,
}: ApprovalCommandViewProps) {
  const normalized = useMemo(() => normalizeApprovalCommand(command), [command]);
  const [expanded, setExpanded] = useState(false);

  // Reset expansion state if a different command replaces this card instance.
  useEffect(() => {
    setExpanded(false);
  }, [normalized]);

  const [highlightedLines, setHighlightedLines] = useState<HighlightedLine[] | null>(() =>
    highlightShellCommandSync(normalized),
  );

  useEffect(() => {
    const sync = highlightShellCommandSync(normalized);
    if (sync) {
      setHighlightedLines(sync);
      return;
    }
    setHighlightedLines(null);
    let cancelled = false;
    void loadShellCommandParsers(normalized).then(() => {
      if (cancelled) return;
      setHighlightedLines(highlightShellCommandSync(normalized) ?? plainCodeToLines(normalized));
    });
    return () => {
      cancelled = true;
    };
  }, [normalized]);

  const lines = useMemo(
    () => highlightedLines ?? plainCodeToLines(normalized),
    [highlightedLines, normalized],
  );

  const totalLines = lines.length;
  const exceedsLines = totalLines > collapseLineThreshold;
  const exceedsChars = normalized.length > collapseCharThreshold;
  const collapsible = exceedsLines || exceedsChars;

  if (!collapsible) {
    return (
      <div className={s.commandWrap}>
        <div className={s.commandBox} data-testid="approval-command">
          {renderHighlightedLines(lines, 0, false)}
        </div>
      </div>
    );
  }

  const expandLabel =
    exceedsLines || totalLines > 1
      ? `展开完整命令（共 ${totalLines} 行）`
      : `展开完整命令（共 ${normalized.length} 字符）`;

  const useLineSlice = totalLines > COMMAND_COLLAPSED_PREVIEW_LINES;
  const headLines = useLineSlice ? lines.slice(0, COMMAND_COLLAPSED_PREVIEW_LINES) : [];
  const tailLines = useLineSlice ? lines.slice(COMMAND_COLLAPSED_PREVIEW_LINES) : [];
  const charPreviewLines = !useLineSlice
    ? sliceLinesToCharLimit(lines, COMMAND_COLLAPSED_CHAR_PREVIEW)
    : [];

  return (
    <div className={s.commandWrap}>
      <div
        className={s.commandBox}
        data-testid="approval-command"
        data-collapsed={!expanded ? "true" : undefined}
        data-expanded={expanded ? "true" : undefined}
      >
        {useLineSlice ? (
          <>
            {renderHighlightedLines(headLines, 0, expanded && tailLines.length > 0)}
            <Collapsible open={expanded} speed="fast">
              {renderHighlightedLines(tailLines, COMMAND_COLLAPSED_PREVIEW_LINES, false)}
            </Collapsible>
          </>
        ) : expanded ? (
          renderHighlightedLines(lines, 0, false)
        ) : (
          renderHighlightedLines(charPreviewLines, 0, false)
        )}
      </div>
      <button
        type="button"
        className={s.commandToggleBtn}
        aria-expanded={expanded}
        data-testid="approval-command-toggle"
        onClick={() => setExpanded((prev) => !prev)}
      >
        <CollapsibleChevron open={expanded} size={12} speed="fast" />
        <span>{expanded ? "收起命令" : expandLabel}</span>
      </button>
    </div>
  );
}
