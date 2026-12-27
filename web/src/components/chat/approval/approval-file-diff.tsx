import { useMemo, useState } from "react";
import {
  DocCodeIcon,
  SysWarnIcon,
} from "@hermes/icons";
import type { ApprovalFileDiff } from "@hermes/protocol";
import { Collapsible, CollapsibleChevron } from "@/components/ui/collapsible";
import s from "./approval-card.module.css";

export type UnifiedDiffLineKind = "add" | "remove" | "hunk" | "meta" | "context";

export interface ParsedUnifiedDiffLine {
  kind: UnifiedDiffLineKind;
  text: string;
}

export const DEFAULT_COLLAPSE_THRESHOLD = 24;
const DEFAULT_COLLAPSED_LINES = 16;

export function classifyDiffLine(line: string): UnifiedDiffLineKind {
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff --git") || line.startsWith("index ")) {
    return "meta";
  }
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "remove";
  return "context";
}

export function parseUnifiedDiffLines(diff: string): ParsedUnifiedDiffLine[] {
  if (!diff) return [];
  const raw = diff.replace(/\r\n/g, "\n").split("\n");
  // Drop a single trailing empty line introduced by final newline.
  if (raw.length > 1 && raw[raw.length - 1] === "") {
    raw.pop();
  }
  return raw.map((text) => ({
    kind: classifyDiffLine(text),
    text,
  }));
}

export interface ApprovalFileDiffViewProps {
  fileDiff: ApprovalFileDiff;
  collapseThreshold?: number;
}

export function ApprovalFileDiffView({
  fileDiff,
  collapseThreshold = DEFAULT_COLLAPSE_THRESHOLD,
}: ApprovalFileDiffViewProps) {
  const lines = useMemo(() => parseUnifiedDiffLines(fileDiff.diff), [fileDiff.diff]);
  const [expanded, setExpanded] = useState(false);

  const stats = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const line of lines) {
      if (line.kind === "add") added += 1;
      else if (line.kind === "remove") removed += 1;
    }
    return { added, removed };
  }, [lines]);

  const collapsible = lines.length > collapseThreshold;
  const headLines = collapsible ? lines.slice(0, DEFAULT_COLLAPSED_LINES) : lines;
  const tailLines = collapsible ? lines.slice(DEFAULT_COLLAPSED_LINES) : [];

  return (
    <div className={s.diffWrap} data-testid="approval-file-diff">
      <div className={s.diffHead}>
        <span className={s.diffPath} title={fileDiff.path}>
          <DocCodeIcon size={12} aria-hidden="true" />
          <span>{fileDiff.path}</span>
        </span>
        <span className={s.diffStats} aria-label={`新增 ${stats.added} 行，删除 ${stats.removed} 行`}>
          <span className={s.diffStatAdd}>+{stats.added}</span>
          <span className={s.diffStatRemove}>-{stats.removed}</span>
        </span>
      </div>

      {fileDiff.partial ? (
        <div
          className={s.diffPartialNotice}
          role="status"
          data-testid="approval-file-diff-partial"
        >
          <SysWarnIcon size={12} aria-hidden="true" />
          <span>文件较大，仅展示改动片段（中间部分已省略）</span>
        </div>
      ) : null}

      <div className={s.diffBody} role="region" aria-label={`文件 ${fileDiff.path} 的改动预览`}>
        {headLines.map((line, index) => (
          <code
            key={index}
            className={s.diffLine}
            data-kind={line.kind}
          >
            {line.text || " "}
          </code>
        ))}
        {collapsible ? (
          <Collapsible open={expanded} speed="fast">
            {tailLines.map((line, index) => (
              <code
                key={DEFAULT_COLLAPSED_LINES + index}
                className={s.diffLine}
                data-kind={line.kind}
              >
                {line.text || " "}
              </code>
            ))}
          </Collapsible>
        ) : null}
      </div>

      {collapsible ? (
        <button
          type="button"
          className={s.diffToggleBtn}
          aria-expanded={expanded}
          data-testid="approval-file-diff-toggle"
          onClick={() => setExpanded((prev) => !prev)}
        >
          <CollapsibleChevron open={expanded} size={12} speed="fast" />
          <span>{expanded ? "收起 Diff" : `展开完整 Diff（共 ${lines.length} 行）`}</span>
        </button>
      ) : null}
    </div>
  );
}
