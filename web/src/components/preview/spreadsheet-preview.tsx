import { useEffect, useMemo, useState } from "react";
import { NavExternalIcon, SysWarnIcon } from "@hermes/icons";
import { LoadingState } from "@hermes/shared-ui";
import {
  columnIndexToLabel,
  parseXlsxWorkbook,
  XLSX_DEFAULT_MAX_ROWS,
  type ParsedXlsxWorkbook,
} from "@/lib/xlsx-parser";
import { formatOperationError } from "@/lib/error-normalizer";
import s from "./spreadsheet-preview.module.css";

export interface SpreadsheetPreviewProps {
  filePath: string;
  loadBytes: () => Promise<ArrayBuffer | null>;
  maxRows?: number;
  onOpenExternal?: (path: string) => void;
}

export function SpreadsheetPreview({
  filePath,
  loadBytes,
  maxRows = XLSX_DEFAULT_MAX_ROWS,
  onOpenExternal,
}: SpreadsheetPreviewProps) {
  const [workbook, setWorkbook] = useState<ParsedXlsxWorkbook | null>(null);
  const [activeSheetIdx, setActiveSheetIdx] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setWorkbook(null);
    setActiveSheetIdx(0);

    void (async () => {
      try {
        const buffer = await loadBytes();
        if (cancelled) return;
        if (!buffer) {
          setError("无法读取工作簿文件内容（可能超过大小限制或当前不在桌面端）。");
          return;
        }
        const parsed = await parseXlsxWorkbook(buffer, { maxRows });
        if (cancelled) return;
        setWorkbook(parsed);
      } catch (err) {
        if (cancelled) return;
        setError(formatOperationError(err, "解析 Excel 工作簿"));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [filePath, loadBytes, maxRows]);

  const activeSheet = useMemo(() => {
    if (!workbook || workbook.sheets.length === 0) return null;
    return workbook.sheets[activeSheetIdx] ?? workbook.sheets[0] ?? null;
  }, [activeSheetIdx, workbook]);

  const columnHeaders = useMemo(() => {
    const count = activeSheet?.columnCount ?? 0;
    return Array.from({ length: count }, (_, idx) => columnIndexToLabel(idx));
  }, [activeSheet?.columnCount]);

  if (loading) {
    return (
      <div className={s.root} data-testid="spreadsheet-preview">
        <LoadingState variant="block" label="正在解析 Excel 工作簿…" />
      </div>
    );
  }

  if (error || !activeSheet) {
    return (
      <div className={s.root} data-testid="spreadsheet-preview">
        <div className={s.empty} role="status">
          <SysWarnIcon size={24} aria-hidden="true" />
          <div>{error ?? "工作簿为空或暂不支持预览。"}</div>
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
    <div className={s.root} data-testid="spreadsheet-preview">
      <div className={s.toolbar}>
        <div className={s.metaGroup}>
          <span className={s.badge}>XLSX</span>
          <span className={s.badge}>
            {activeSheet.totalRows.toLocaleString()} 行 × {activeSheet.totalColumns} 列
          </span>
          {activeSheet.truncated ? (
            <span className={s.warnBadge} data-testid="spreadsheet-truncated-badge">
              仅展示前 {activeSheet.displayedRows.toLocaleString()} 行 × {activeSheet.columnCount} 列 / 共{" "}
              {activeSheet.totalRows.toLocaleString()} 行
            </span>
          ) : null}
        </div>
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

      {activeSheet.rows.length === 0 || activeSheet.columnCount === 0 ? (
        <div className={s.empty}>当前工作表「{activeSheet.name}」没有数据。</div>
      ) : (
        <div className={s.scrollArea} data-testid="spreadsheet-scroll-area">
          <table className={s.table}>
            <thead>
              <tr>
                <th className={s.cornerCell} aria-label="行号" />
                {columnHeaders.map((label) => (
                  <th key={label} scope="col">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {activeSheet.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  <th className={s.rowHeader} scope="row">
                    {rowIndex + 1}
                  </th>
                  {row.map((cell, colIndex) => {
                    if (cell.hiddenByMerge) return null;
                    return (
                      <td
                        key={colIndex}
                        className={s.cell}
                        rowSpan={cell.rowSpan}
                        colSpan={cell.colSpan}
                        data-type={cell.type}
                        data-formula={cell.formula ? "true" : undefined}
                        title={cell.formula ? `公式：=${cell.formula}` : undefined}
                      >
                        {cell.value}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {workbook && workbook.sheets.length > 0 ? (
        <div className={s.sheetBar} role="tablist" aria-label="工作表切换">
          {workbook.sheets.map((sheet, idx) => (
            <button
              key={`${sheet.name}-${idx}`}
              type="button"
              role="tab"
              aria-selected={idx === activeSheetIdx}
              className={s.sheetTab}
              data-active={idx === activeSheetIdx ? "true" : undefined}
              onClick={() => setActiveSheetIdx(idx)}
            >
              {sheet.name}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
