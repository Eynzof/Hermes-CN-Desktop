import { useState } from "react";
import {
  ChatUndoIcon,
  CtrlChevronDownIcon,
  CtrlChevronRightIcon,
  DocCodeIcon,
  SysInfoIcon,
} from "@hermes/icons";
import type { ParsedDiffFileSection } from "@/lib/checkpoint-diff";
import s from "./checkpoint-drawer.module.css";

export interface CheckpointDiffViewProps {
  sections: readonly ParsedDiffFileSection[];
  statText?: string;
  restoringFile: string | null;
  disabled?: boolean;
  onRestoreFile: (filePath: string) => void;
}

const STATUS_LABEL: Record<ParsedDiffFileSection["status"], string> = {
  modified: "修改",
  added: "新增",
  deleted: "删除",
  renamed: "重命名",
};

export function CheckpointDiffView({
  sections,
  statText,
  restoringFile,
  disabled = false,
  onRestoreFile,
}: CheckpointDiffViewProps) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  if (sections.length === 0) {
    return (
      <div className={s.diffEmpty} data-testid="checkpoint-diff-empty">
        <SysInfoIcon size={16} aria-hidden="true" />
        <span>当前工作区与该快照完全一致，没有文件差异。</span>
      </div>
    );
  }

  const toggle = (filePath: string) => {
    setCollapsed((prev) => ({ ...prev, [filePath]: !prev[filePath] }));
  };

  return (
    <div className={s.diffSectionList} data-testid="checkpoint-diff-view">
      {statText?.trim() ? (
        <div className={s.diffStatSummary}>
          <span>涉及 {sections.length} 个文件变更（快照 vs 当前工作区）</span>
        </div>
      ) : null}

      {sections.map((section) => {
        const isCollapsed = Boolean(collapsed[section.path]);
        const canRestoreSingle = section.path !== "工作区变更";
        const isThisRestoring = restoringFile === section.path;
        return (
          <div
            key={section.path}
            className={s.diffCard}
            data-testid="checkpoint-diff-file"
            data-file-path={section.path}
          >
            <div className={s.diffCardHead}>
              <button
                type="button"
                className={s.diffFileToggle}
                onClick={() => toggle(section.path)}
                aria-expanded={!isCollapsed}
                title={section.path}
              >
                {isCollapsed ? (
                  <CtrlChevronRightIcon size={12} aria-hidden="true" />
                ) : (
                  <CtrlChevronDownIcon size={12} aria-hidden="true" />
                )}
                <DocCodeIcon size={12} aria-hidden="true" />
                <span className={s.diffFilePath}>{section.path}</span>
              </button>

              <div className={s.diffFileRight}>
                <span className={s.diffStatusBadge} data-status={section.status}>
                  {STATUS_LABEL[section.status]}
                </span>
                {section.added > 0 || section.removed > 0 ? (
                  <span className={s.diffCounters}>
                    <span className={s.diffAddCount}>+{section.added}</span>
                    <span className={s.diffDelCount}>-{section.removed}</span>
                  </span>
                ) : null}
                {canRestoreSingle ? (
                  <button
                    type="button"
                    className={s.singleFileRestoreBtn}
                    disabled={disabled || Boolean(restoringFile)}
                    onClick={() => onRestoreFile(section.path)}
                    title={`仅恢复 ${section.path} 到此检查点`}
                    data-testid={`restore-single-file-${section.path}`}
                  >
                    <ChatUndoIcon size={12} aria-hidden="true" />
                    <span>{isThisRestoring ? "恢复中…" : "仅恢复此文件"}</span>
                  </button>
                ) : null}
              </div>
            </div>

            {!isCollapsed ? (
              section.truncatedOnly ? (
                <div className={s.diffTruncatedHint}>
                  完整 Diff 较长已由内核截断预览；仍可直接点击右上角「仅恢复此文件」或恢复整个工作区。
                </div>
              ) : (
                <div className={s.diffCodeBody} role="region" aria-label={`${section.path} 差异`}>
                  {section.lines.map((line, index) => (
                    <code key={index} className={s.diffCodeLine} data-kind={line.kind}>
                      {line.text || " "}
                    </code>
                  ))}
                </div>
              )
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
