import { useEffect, useMemo, useState } from "react";
import {
  CtrlArrowDownIcon,
  CtrlArrowUpIcon,
  NavExternalIcon,
  SysWarnIcon,
} from "@hermes/icons";
import { LoadingState } from "@hermes/shared-ui";
import {
  desktopPreviewBridge,
  toWorkspaceRelativePath,
  type TabularPreviewResult,
} from "@/lib/desktop-preview-bridge";
import { formatOperationError } from "@/lib/error-normalizer";
import s from "./tabular-preview.module.css";

export interface TabularPreviewProps {
  filePath: string;
  workspaceRoot: string;
  grant?: string;
  fallbackText?: string;
  maxRows?: number;
  reloadTick?: number;
  onOpenExternal?: (path: string) => void;
}

type SortDirection = "asc" | "desc";

interface SortState {
  columnIndex: number;
  direction: SortDirection;
}

function formatDelimiterLabel(delimiter: string): string {
  switch (delimiter) {
    case "\t":
      return "Tab (TSV)";
    case ",":
      return "逗号 (CSV)";
    case ";":
      return "分号 (;)";
    case "|":
      return "竖线 (|)";
    default:
      return delimiter || ",";
  }
}

function compareCellValues(a: string, b: string): number {
  const trimmedA = a.trim();
  const trimmedB = b.trim();
  if (trimmedA === trimmedB) return 0;
  if (!trimmedA) return 1;
  if (!trimmedB) return -1;

  const numA = Number(trimmedA.replace(/,/g, ""));
  const numB = Number(trimmedB.replace(/,/g, ""));
  if (Number.isFinite(numA) && Number.isFinite(numB)) {
    return numA - numB;
  }
  return trimmedA.localeCompare(trimmedB, "zh-CN", { numeric: true, sensitivity: "base" });
}

export function TabularPreview({
  filePath,
  workspaceRoot,
  grant = "",
  fallbackText,
  maxRows = 5000,
  reloadTick = 0,
  onOpenExternal,
}: TabularPreviewProps) {
  const [data, setData] = useState<TabularPreviewResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<SortState | null>(null);

  const isTsv = /\.tsv$/i.test(filePath);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSort(null);

    const relPath = toWorkspaceRelativePath(workspaceRoot, filePath) ?? filePath;

    void desktopPreviewBridge
      .readTabularPreview(
        { grant, relPath, maxRows },
        fallbackText !== undefined
          ? { text: fallbackText, delimiter: isTsv ? "\t" : undefined }
          : undefined,
      )
      .then((res) => {
        if (cancelled) return;
        if (!res) {
          setData(null);
          setError("未能解析该表格文件（如为非 UTF-8 编码，请确保桌面端表格解析服务可用或使用外部程序打开）。");
          return;
        }
        setData(res);
      })
      .catch((err) => {
        if (cancelled) return;
        setData(null);
        setError(formatOperationError(err, "解析表格文件"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [fallbackText, filePath, grant, isTsv, maxRows, reloadTick, workspaceRoot]);

  const sortedRows = useMemo(() => {
    if (!data) return [];
    const indexed = data.rows.map((cells, originalIndex) => ({ cells, originalIndex }));
    if (!sort) return indexed;
    const factor = sort.direction === "asc" ? 1 : -1;
    return [...indexed].sort((a, b) => {
      const cmp = compareCellValues(
        a.cells[sort.columnIndex] ?? "",
        b.cells[sort.columnIndex] ?? "",
      );
      return cmp !== 0 ? cmp * factor : a.originalIndex - b.originalIndex;
    });
  }, [data, sort]);

  const toggleSort = (columnIndex: number) => {
    setSort((prev) => {
      if (!prev || prev.columnIndex !== columnIndex) {
        return { columnIndex, direction: "asc" };
      }
      if (prev.direction === "asc") {
        return { columnIndex, direction: "desc" };
      }
      return null;
    });
  };

  if (loading) {
    return (
      <div className={s.root} data-testid="tabular-preview">
        <LoadingState variant="block" label="正在解析表格数据…" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className={s.root} data-testid="tabular-preview">
        <div className={s.empty} role="status">
          <SysWarnIcon size={24} aria-hidden="true" />
          <div>{error ?? "表格内容为空。"}</div>
          {onOpenExternal ? (
            <button
              type="button"
              className={s.actionBtn}
              onClick={() => onOpenExternal(filePath)}
            >
              <NavExternalIcon size={12} aria-hidden="true" />
              用系统默认应用打开
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className={s.root} data-testid="tabular-preview">
      <div className={s.toolbar}>
        <div className={s.metaGroup}>
          <span className={s.badge} data-testid="tabular-encoding-badge">
            {data.encoding}
          </span>
          <span className={s.badge}>{formatDelimiterLabel(data.delimiter)}</span>
          <span className={s.badge}>
            {data.totalRows.toLocaleString()} 行 × {data.columnCount} 列
          </span>
          {data.truncated ? (
            <span className={s.warnBadge}>
              已展示前 {data.rows.length.toLocaleString()} 行 / 共{" "}
              {data.totalRows.toLocaleString()} 行
            </span>
          ) : null}
        </div>
      </div>

      {data.headers.length === 0 ? (
        <div className={s.empty}>当前表格文件没有可显示的列。</div>
      ) : (
        <div className={s.scrollArea} data-testid="tabular-scroll-area">
          <table className={s.table}>
            <thead>
              <tr>
                <th className={s.indexHeader} scope="col">
                  #
                </th>
                {data.headers.map((header, idx) => {
                  const activeDir = sort?.columnIndex === idx ? sort.direction : null;
                  return (
                    <th
                      key={`${header}-${idx}`}
                      scope="col"
                      aria-sort={
                        activeDir === "asc"
                          ? "ascending"
                          : activeDir === "desc"
                            ? "descending"
                            : "none"
                      }
                    >
                      <button
                        type="button"
                        className={s.sortBtn}
                        aria-label={`按 ${header} 排序`}
                        onClick={() => toggleSort(idx)}
                      >
                        <span>{header}</span>
                        {activeDir === "asc" ? (
                          <CtrlArrowUpIcon size={12} className={s.sortIcon} aria-hidden="true" />
                        ) : activeDir === "desc" ? (
                          <CtrlArrowDownIcon size={12} className={s.sortIcon} aria-hidden="true" />
                        ) : null}
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody data-testid="tabular-preview-tbody">
              {sortedRows.map(({ cells, originalIndex }) => (
                <tr key={originalIndex}>
                  <td className={s.rowIndexCell}>{originalIndex + 1}</td>
                  {data.headers.map((_, colIdx) => (
                    <td key={colIdx} className={s.cell}>
                      {cells[colIdx] ?? ""}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
