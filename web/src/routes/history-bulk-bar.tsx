import { ChatArchiveIcon, ChatDeleteIcon } from "@hermes/icons";
import s from "./history.module.css";

/**
 * Apply single-row or Shift+click contiguous range selection over scoped
 * composite row keys in visible DOM order.
 */
export function applyScopedRangeSelection(
  prev: ReadonlySet<string>,
  visibleKeys: readonly string[],
  anchorKey: string | null,
  targetKey: string,
  checked: boolean,
  shiftKey: boolean,
): Set<string> {
  const next = new Set(prev);
  if (shiftKey && anchorKey) {
    const startIdx = visibleKeys.indexOf(anchorKey);
    const endIdx = visibleKeys.indexOf(targetKey);
    if (startIdx >= 0 && endIdx >= 0) {
      const [lo, hi] = startIdx <= endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
      for (let i = lo; i <= hi; i += 1) {
        const key = visibleKeys[i]!;
        if (checked) next.add(key);
        else next.delete(key);
      }
      return next;
    }
  }
  if (checked) next.add(targetKey);
  else next.delete(targetKey);
  return next;
}

export interface HistoryBulkBarProps {
  archiveScope: "active" | "archived";
  selectedCount: number;
  visibleCount: number;
  allVisibleSelected: boolean;
  busy: boolean;
  progressLabel?: string | null;
  feedback?: string | null;
  onSelectVisible: () => void;
  onClear: () => void;
  onBulkArchive: () => void;
  onBulkUnarchive: () => void;
  onBulkDelete: () => void;
  onExit: () => void;
}

export function HistoryBulkBar({
  archiveScope,
  selectedCount,
  visibleCount,
  allVisibleSelected,
  busy,
  progressLabel,
  feedback,
  onSelectVisible,
  onClear,
  onBulkArchive,
  onBulkUnarchive,
  onBulkDelete,
  onExit,
}: HistoryBulkBarProps) {
  return (
    <div className={s.bulkBar} data-active={selectedCount > 0 ? "true" : undefined}>
      {progressLabel ? (
        <span className={s.bulkFeedback} data-testid="history-bulk-progress" role="status">
          {progressLabel}
        </span>
      ) : null}
      {feedback ? (
        <span className={s.bulkFeedback} data-testid="history-bulk-feedback" role="status">
          {feedback}
        </span>
      ) : null}
      <span>
        已选 {selectedCount} 个对话
        {visibleCount > 0 ? ` · 当前筛选 ${visibleCount} 个` : ""}
      </span>
      <button
        type="button"
        onClick={onSelectVisible}
        disabled={visibleCount === 0 || allVisibleSelected || busy}
      >
        全选筛选结果
      </button>
      <button
        type="button"
        onClick={onClear}
        disabled={selectedCount === 0 || busy}
      >
        清空选择
      </button>
      {archiveScope === "active" ? (
        <button
          type="button"
          className={s.bulkPrimary}
          data-testid="history-bulk-archive-btn"
          onClick={onBulkArchive}
          disabled={selectedCount === 0 || busy}
        >
          <ChatArchiveIcon size={12} aria-hidden="true" />
          批量归档
        </button>
      ) : (
        <button
          type="button"
          className={s.bulkPrimary}
          data-testid="history-bulk-unarchive-btn"
          onClick={onBulkUnarchive}
          disabled={selectedCount === 0 || busy}
        >
          <ChatArchiveIcon size={12} aria-hidden="true" />
          批量取消归档
        </button>
      )}
      <button
        type="button"
        className={s.bulkDanger}
        onClick={onBulkDelete}
        disabled={selectedCount === 0 || busy}
      >
        <ChatDeleteIcon size={12} aria-hidden="true" />
        删除所选
      </button>
      <button type="button" onClick={onExit} disabled={busy}>
        退出批量操作
      </button>
    </div>
  );
}
