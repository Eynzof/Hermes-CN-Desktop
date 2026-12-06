import { useMemo, useState } from "react";
import { collapseDiff, diffLines, diffStats, type DiffLine } from "@/lib/line-diff";
import s from "./soul-workbench.module.css";

interface SoulDiffViewProps {
  before: string;
  after: string;
  beforeLabel: string;
  afterLabel: string;
}

function Row({ line }: { line: DiffLine }) {
  const sign = line.type === "add" ? "+" : line.type === "del" ? "−" : " ";
  return (
    <div className={s.diffRow} data-type={line.type}>
      <span className={s.diffNo}>{line.oldNo ?? ""}</span>
      <span className={s.diffNo}>{line.newNo ?? ""}</span>
      <span className={s.diffSign} aria-hidden="true">{sign}</span>
      <span className={s.diffText}>{line.text || " "}</span>
    </div>
  );
}

export function SoulDiffView({ before, after, beforeLabel, afterLabel }: SoulDiffViewProps) {
  const lines = useMemo(() => diffLines(before, after), [before, after]);
  const stats = useMemo(() => diffStats(lines), [lines]);
  const blocks = useMemo(() => collapseDiff(lines), [lines]);
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set());

  return (
    <div className={s.diff}>
      <div className={s.diffLegend}>
        <span data-type="del">− {beforeLabel}</span>
        <span data-type="add">+ {afterLabel}</span>
        <span className={s.diffStats}>
          {stats.added === 0 && stats.removed === 0 ? "内容完全相同" : `+${stats.added} 行 / −${stats.removed} 行`}
        </span>
      </div>
      <div className={s.diffBody} role="table" aria-label="内容差异">
        {blocks.map((block, index) =>
          block.kind === "lines" || expanded.has(index) ? (
            block.lines.map((line, i) => <Row key={`${index}-${i}`} line={line} />)
          ) : (
            <button
              key={index}
              type="button"
              className={s.diffCollapsed}
              onClick={() => setExpanded((prev) => new Set(prev).add(index))}
            >
              展开 {block.count} 行未改动的内容
            </button>
          ),
        )}
      </div>
    </div>
  );
}
