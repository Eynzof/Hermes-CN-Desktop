import { useMemo, useState } from "react";
import {
  ChatUndoIcon,
  DocListIcon,
  DocTreeIcon,
  SysLockIcon,
} from "@hermes/icons";
import type { ReviewFile } from "@/lib/runtime";
import { Collapsible, CollapsibleChevron } from "@/components/ui/collapsible";
import { buildReviewFlatList, buildReviewTree, type ReviewTreeNode } from "@/lib/review-tree";
import type { ReviewTreeMode } from "@/hooks/use-review";
import s from "./review-tab.module.css";

interface ReviewFileListProps {
  files: ReviewFile[];
  selectedPath: string | null;
  treeMode: ReviewTreeMode;
  allowRevert: boolean;
  canRevertAll: boolean;
  onSelect: (file: ReviewFile) => void;
  onRevert: (path: string) => void;
  onRevertAll: () => void;
  onToggleTreeMode: () => void;
}

const STATUS_TONE: Record<string, string> = {
  A: "added",
  C: "added",
  D: "removed",
  M: "modified",
  R: "renamed",
  U: "conflict",
  "?": "untracked",
};

function statusTone(status: string): string {
  return STATUS_TONE[status] ?? "modified";
}

export function ReviewFileList({
  files,
  selectedPath,
  treeMode,
  allowRevert,
  canRevertAll,
  onSelect,
  onRevert,
  onRevertAll,
  onToggleTreeMode,
}: ReviewFileListProps) {
  const [filterQuery, setFilterQuery] = useState("");
  const query = filterQuery.trim().toLowerCase();

  const filteredFiles = useMemo(
    () => (query ? files.filter((file) => file.path.toLowerCase().includes(query)) : files),
    [files, query],
  );

  const nodes = useMemo(
    () => (treeMode === "tree" ? buildReviewTree(filteredFiles) : buildReviewFlatList(filteredFiles)),
    [filteredFiles, treeMode],
  );

  const totals = useMemo(
    () =>
      filteredFiles.reduce(
        (acc, file) => ({ added: acc.added + file.added, removed: acc.removed + file.removed }),
        { added: 0, removed: 0 },
      ),
    [filteredFiles],
  );

  return (
    <div className={s.filesSection} data-testid="review-file-list">
      <div className={s.filesHead}>
        <div className={s.filesSummary}>
          <span>
            {query ? `${filteredFiles.length}/${files.length} 个文件` : `${files.length} 个文件`}
          </span>
          <StatPair added={totals.added} removed={totals.removed} />
        </div>
        <input
          type="search"
          className={s.filterInput}
          value={filterQuery}
          onChange={(event) => setFilterQuery(event.target.value)}
          placeholder="筛选路径"
          aria-label="筛选改动文件"
          data-testid="review-file-filter"
        />
        <div className={s.filesHeadActions}>
          <button
            type="button"
            className={s.iconBtn}
            onClick={onToggleTreeMode}
            data-active={treeMode === "tree" ? "true" : undefined}
            title={treeMode === "tree" ? "切换为列表视图" : "切换为树状视图"}
            aria-label={treeMode === "tree" ? "切换为列表视图" : "切换为树状视图"}
          >
            {treeMode === "tree" ? (
              <DocListIcon size={12} aria-hidden="true" />
            ) : (
              <DocTreeIcon size={12} aria-hidden="true" />
            )}
          </button>
          {canRevertAll ? (
            <button
              type="button"
              className={s.iconBtn}
              onClick={onRevertAll}
              disabled={files.length === 0}
              title="还原全部改动"
              aria-label="还原全部改动"
            >
              <ChatUndoIcon size={12} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      <div className={s.filesList} role="list">
        {nodes.length > 0 ? (
          <NodeRows
            nodes={nodes}
            depth={0}
            selectedPath={selectedPath}
            allowRevert={allowRevert}
            onSelect={onSelect}
            onRevert={onRevert}
          />
        ) : (
          <div className={s.emptyFilterHint}>
            没有匹配的改动文件。
          </div>
        )}
      </div>
    </div>
  );
}

function NodeRows({
  nodes,
  depth,
  selectedPath,
  allowRevert,
  onSelect,
  onRevert,
}: {
  nodes: ReviewTreeNode[];
  depth: number;
  selectedPath: string | null;
  allowRevert: boolean;
  onSelect: (file: ReviewFile) => void;
  onRevert: (path: string) => void;
}) {
  return (
    <>
      {nodes.map((node) =>
        node.isDir ? (
          <DirRow
            key={node.id}
            node={node}
            depth={depth}
            selectedPath={selectedPath}
            allowRevert={allowRevert}
            onSelect={onSelect}
            onRevert={onRevert}
          />
        ) : (
          <FileRow
            key={node.id}
            node={node}
            depth={depth}
            selected={node.file?.path === selectedPath}
            allowRevert={allowRevert}
            onSelect={onSelect}
            onRevert={onRevert}
          />
        ),
      )}
    </>
  );
}

function DirRow({
  node,
  depth,
  selectedPath,
  allowRevert,
  onSelect,
  onRevert,
}: {
  node: ReviewTreeNode;
  depth: number;
  selectedPath: string | null;
  allowRevert: boolean;
  onSelect: (file: ReviewFile) => void;
  onRevert: (path: string) => void;
}) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button
        type="button"
        className={s.fileRow}
        style={{ paddingLeft: depth * 12 + 8 }}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title={node.name}
      >
        <CollapsibleChevron open={open} size={12} />
        <span className={s.fileName}>{node.name}</span>
        <span className={s.fileBadges}>
          <StatPair added={node.added} removed={node.removed} />
        </span>
      </button>
      <Collapsible open={open && Boolean(node.children?.length)}>
        {node.children ? (
          <NodeRows
            nodes={node.children}
            depth={depth + 1}
            selectedPath={selectedPath}
            allowRevert={allowRevert}
            onSelect={onSelect}
            onRevert={onRevert}
          />
        ) : null}
      </Collapsible>
    </>
  );
}

function FileRow({
  node,
  depth,
  selected,
  allowRevert,
  onSelect,
  onRevert,
}: {
  node: ReviewTreeNode;
  depth: number;
  selected: boolean;
  allowRevert: boolean;
  onSelect: (file: ReviewFile) => void;
  onRevert: (path: string) => void;
}) {
  const file = node.file;
  if (!file) return null;

  return (
    <div
      className={s.fileRow}
      role="listitem"
      data-selected={selected ? "true" : undefined}
      data-testid={`review-file-row-${file.path}`}
      style={{ paddingLeft: depth * 12 + 8 }}
      onClick={() => onSelect(file)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect(file);
        }
      }}
      tabIndex={0}
      title={file.path}
    >
      <span className={s.statusBadge} data-tone={statusTone(file.status)} aria-label={`状态 ${file.status}`}>
        {file.status}
      </span>
      <span className={s.fileName}>{node.name}</span>
      {node.dir ? <span className={s.fileDir}>{node.dir}</span> : null}
      <span className={s.fileBadges}>
        {file.hasBothZones ? (
          <span
            className={s.zoneTag}
            title="暂存区与工作区均有改动"
            data-testid="review-both-zones-badge"
          >
            含双区
          </span>
        ) : null}
        {file.sensitive ? (
          file.hasStaged ? (
            <span
              className={s.sensitiveTag}
              data-staged="true"
              title="敏感文件已在暂存区，本次提交会包含它"
              data-testid="review-staged-sensitive-badge"
            >
              <SysLockIcon size={12} aria-hidden="true" />
              <span>已暂存敏感</span>
            </span>
          ) : (
            <span
              className={s.sensitiveTag}
              title="敏感文件，暂存区为空时提交会自动跳过"
              data-testid="review-sensitive-badge"
            >
              <SysLockIcon size={12} aria-hidden="true" />
              <span>敏感</span>
            </span>
          )
        ) : null}
        <StatPair added={file.added} removed={file.removed} />
        {allowRevert && Boolean(file.hasStaged || file.hasUnstaged) ? (
          <button
            type="button"
            className={s.rowRevertBtn}
            onClick={(event) => {
              event.stopPropagation();
              onRevert(file.path);
            }}
            title="还原此文件"
            aria-label={`还原 ${file.path}`}
          >
            <ChatUndoIcon size={12} aria-hidden="true" />
          </button>
        ) : null}
      </span>
    </div>
  );
}

export function StatPair({ added, removed }: { added: number; removed: number }) {
  if (added === 0 && removed === 0) return null;
  return (
    <span className={s.statPair}>
      {added > 0 ? <span className={s.statAdd}>+{added}</span> : null}
      {removed > 0 ? <span className={s.statDel}>−{removed}</span> : null}
    </span>
  );
}
