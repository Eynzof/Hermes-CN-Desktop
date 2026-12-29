import { useEffect, useMemo, useState } from "react";
import { Dialog } from "@hermes/shared-ui";
import {
  CtrlCheckIcon,
  CtrlCloseIcon,
  CtrlPlusIcon,
  DocFolderIcon,
} from "@hermes/icons";
import type { SessionFolder } from "@/lib/session-folders";
import {
  MAX_ORGANIZE_FOLDER_NAME_LEN,
  computeEffectiveOrganizeSelection,
  type EffectiveOrganizeSelection,
  type OrganizePlan,
  type OrganizeProposedMove,
} from "@/lib/session-organize";
import s from "./organize-sessions-modal.module.css";

export interface OrganizeSessionsModalProps {
  open: boolean;
  plan: OrganizePlan | null;
  existingFolders: readonly SessionFolder[];
  onClose: () => void;
  onApply: (selection: EffectiveOrganizeSelection) => void;
}

interface RenderGroup {
  id: string;
  isNew: boolean;
  name: string;
  description: string;
  moves: OrganizeProposedMove[];
}

export function OrganizeSessionsModal({
  open,
  plan,
  existingFolders,
  onClose,
  onApply,
}: OrganizeSessionsModalProps) {
  const [renamedFolders, setRenamedFolders] = useState<Record<string, string>>({});
  const [excludedFolderKeys, setExcludedFolderKeys] = useState<Set<string>>(() => new Set());
  const [uncheckedSessionIds, setUncheckedSessionIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (!open || !plan) return;
    const initialNames: Record<string, string> = {};
    for (const folder of plan.newFolders) {
      initialNames[folder.key] = folder.name;
    }
    setRenamedFolders(initialNames);
    setExcludedFolderKeys(new Set());
    setUncheckedSessionIds(new Set());
  }, [open, plan]);

  const existingById = useMemo(
    () => new Map(existingFolders.map((f) => [f.id, f])),
    [existingFolders],
  );

  const groups = useMemo<RenderGroup[]>(() => {
    if (!plan) return [];
    const out: RenderGroup[] = [];
    for (const nf of plan.newFolders) {
      const moves = plan.moves.filter((m) => m.newFolderKey === nf.key);
      if (moves.length === 0) continue;
      out.push({
        id: nf.key,
        isNew: true,
        name: nf.name,
        description: nf.description,
        moves,
      });
    }
    const existingGroupIds = new Set<string>();
    for (const move of plan.moves) {
      if (!move.folderId || existingGroupIds.has(move.folderId)) continue;
      existingGroupIds.add(move.folderId);
      const folder = existingById.get(move.folderId);
      if (!folder) continue;
      out.push({
        id: folder.id,
        isNew: false,
        name: folder.name,
        description: "",
        moves: plan.moves.filter((m) => m.folderId === folder.id),
      });
    }
    return out;
  }, [existingById, plan]);

  const selection = useMemo<EffectiveOrganizeSelection>(() => {
    if (!plan) {
      return { newFolders: [], moves: [], moveCount: 0, newFolderCount: 0 };
    }
    return computeEffectiveOrganizeSelection(plan, existingFolders, {
      renamedFolders,
      excludedFolderKeys,
      uncheckedSessionIds,
    });
  }, [excludedFolderKeys, existingFolders, plan, renamedFolders, uncheckedSessionIds]);

  if (!open || !plan) return null;

  const toggleGroupExcluded = (key: string) => {
    setExcludedFolderKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleSessionChecked = (moveKey: string) => {
    setUncheckedSessionIds((prev) => {
      const next = new Set(prev);
      if (next.has(moveKey)) next.delete(moveKey);
      else next.add(moveKey);
      return next;
    });
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={s.backdrop} />
        <Dialog.Content
          className={s.modal}
          data-testid="organize-sessions-modal"
          aria-describedby={undefined}
        >
          <div className={s.header}>
            <Dialog.Title asChild>
              <h2 className={s.title}>整理建议</h2>
            </Dialog.Title>
            <button
              type="button"
              className={s.closeBtn}
              aria-label="关闭整理建议弹窗"
              onClick={onClose}
            >
              <CtrlCloseIcon size={16} aria-hidden="true" />
            </button>
          </div>

          <div className={s.summaryBlock}>
            <p className={s.summaryLine} data-testid="organize-summary-line">
              将整理 {selection.moveCount} 个对话，新建 {selection.newFolderCount} 个文件夹
            </p>
            <p className={s.undoHint}>撤销只恢复未更改的归类，保留新文件夹</p>
          </div>

          {plan.fallbackNotice ? (
            <div className={s.fallbackBanner} data-testid="organize-fallback-banner">
              {plan.fallbackNotice}
            </div>
          ) : null}

          <div className={s.scrollBody}>
            {groups.map((group) => {
              const excluded = group.isNew && excludedFolderKeys.has(group.id);
              const checkedCount = group.moves.filter(
                (m) => !uncheckedSessionIds.has(m.sessionKey) && !uncheckedSessionIds.has(m.sessionId),
              ).length;

              return (
                <section
                  key={`${group.isNew ? "new" : "existing"}:${group.id}`}
                  className={s.group}
                  data-excluded={excluded ? "true" : undefined}
                  data-testid={`organize-group-${group.isNew ? "new" : "existing"}`}
                >
                  <div className={s.groupHead}>
                    <span className={s.folderIcon} aria-hidden="true">
                      <DocFolderIcon size={16} />
                    </span>

                    {group.isNew ? (
                      <div className={s.newInputWrap}>
                        <span className={s.newTag}>新建</span>
                        <input
                          type="text"
                          className={s.newInput}
                          data-testid={`organize-new-folder-input-${group.id}`}
                          aria-label={`新建文件夹名称：${group.name}`}
                          value={renamedFolders[group.id] ?? group.name}
                          maxLength={MAX_ORGANIZE_FOLDER_NAME_LEN}
                          disabled={excluded}
                          onChange={(event) => {
                            const nextVal = event.target.value;
                            setRenamedFolders((prev) => ({ ...prev, [group.id]: nextVal }));
                          }}
                        />
                      </div>
                    ) : (
                      <span className={s.existingName}>{group.name}</span>
                    )}

                    {group.isNew ? (
                      <button
                        type="button"
                        className={s.groupRemoveBtn}
                        data-testid={`organize-toggle-group-${group.id}`}
                        aria-label={excluded ? `恢复新建文件夹 ${group.name}` : `移除新建文件夹 ${group.name}`}
                        title={excluded ? "恢复此分组" : "不新建这个文件夹"}
                        onClick={() => toggleGroupExcluded(group.id)}
                      >
                        {excluded ? (
                          <CtrlPlusIcon size={12} aria-hidden="true" />
                        ) : (
                          <CtrlCloseIcon size={12} aria-hidden="true" />
                        )}
                      </button>
                    ) : null}
                  </div>

                  {!excluded ? (
                    <>
                      <div className={s.groupMeta}>
                        <span className={s.groupCount}>移动 {checkedCount} 个对话</span>
                        {group.description ? (
                          <span className={s.groupDesc} title={group.description}>
                            {group.description}
                          </span>
                        ) : null}
                      </div>

                      <div className={s.sessionList}>
                        {group.moves.map((move) => {
                          const checked = !uncheckedSessionIds.has(move.sessionKey);
                          return (
                            <button
                              key={move.sessionKey}
                              type="button"
                              role="checkbox"
                              aria-checked={checked}
                              className={s.sessionItem}
                              data-checked={checked ? "true" : "false"}
                              data-session-key={move.sessionKey}
                              data-testid={`organize-session-check-${move.sessionId}`}
                              onClick={() => toggleSessionChecked(move.sessionKey)}
                            >
                              <span
                                className={s.checkbox}
                                data-checked={checked ? "true" : "false"}
                                aria-hidden="true"
                              >
                                {checked ? <CtrlCheckIcon size={12} /> : null}
                              </span>
                              <span className={s.sessionTitle}>{move.title}</span>
                            </button>
                          );
                        })}
                      </div>
                    </>
                  ) : null}
                </section>
              );
            })}
          </div>

          <div className={s.footer}>
            <button
              type="button"
              className={s.cancelBtn}
              data-testid="organize-cancel-btn"
              onClick={onClose}
            >
              取消
            </button>
            <button
              type="button"
              className={s.applyBtn}
              data-testid="organize-apply-btn"
              disabled={selection.moveCount === 0}
              onClick={() => onApply(selection)}
            >
              应用整理
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
