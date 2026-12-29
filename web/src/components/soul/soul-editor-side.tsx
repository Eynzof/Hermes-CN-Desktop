import { useEffect, useState, type ReactNode } from "react";
import {
  ChatCopyIcon,
  ChatDeleteIcon,
  ChatEditIcon,
  ChatMoreIcon,
  CtrlCloseIcon,
  CtrlPlusIcon,
  DocBundleIcon,
  ImRefreshIcon,
  NavHistoryIcon,
  UiEyeIcon,
} from "@hermes/icons";
import { Badge, Button, Dialog, Popover } from "@hermes/shared-ui";
import { SoulDiffView } from "@/components/persona/soul-diff-view";
import { formatChars, formatSoulTime } from "@/lib/soul-format";
import {
  SOUL_MAX_VERSIONS,
  SOUL_SOURCE_LABELS,
  type SoulPresetMeta,
  type SoulVersionMeta,
} from "@/lib/soul-store";
import s from "./soul-editor-panel.module.css";

export type SoulEditorSideTab = "presets" | "history";

interface SoulEditorSideProps {
  activeTab: SoulEditorSideTab;
  onTabChange(tab: SoulEditorSideTab): void;
  presets: readonly SoulPresetMeta[];
  versions: readonly SoulVersionMeta[];
  currentHash: string | null;
  busy: boolean;
  indexError: string | null;
  isLocalStore: boolean;
  onCreatePreset(): void;
  onSwitchPreset(preset: SoulPresetMeta): void;
  onViewPreset(preset: SoulPresetMeta): void;
  onOverwritePreset(preset: SoulPresetMeta): void;
  onRenamePreset(preset: SoulPresetMeta): void;
  onDuplicatePreset(preset: SoulPresetMeta): void;
  onDeletePreset(preset: SoulPresetMeta): void;
  onOpenVersion(version: SoulVersionMeta): void;
}

export function SoulEditorSide({
  activeTab,
  onTabChange,
  presets,
  versions,
  currentHash,
  busy,
  indexError,
  isLocalStore,
  onCreatePreset,
  onSwitchPreset,
  onViewPreset,
  onOverwritePreset,
  onRenamePreset,
  onDuplicatePreset,
  onDeletePreset,
  onOpenVersion,
}: SoulEditorSideProps) {
  const currentVersionId = currentHash
    ? versions.find((version) => version.hash === currentHash)?.id
    : undefined;

  return (
    <aside className={s.side} aria-label="预设与历史版本">
      <div className={s.sideTabs} role="tablist" aria-label="预设或历史版本">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "presets"}
          data-active={activeTab === "presets" ? "true" : undefined}
          onClick={() => onTabChange("presets")}
        >
          <DocBundleIcon size={16} />
          <span>预设</span>
          <span className={s.tabCount}>{presets.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "history"}
          data-active={activeTab === "history" ? "true" : undefined}
          onClick={() => onTabChange("history")}
        >
          <NavHistoryIcon size={16} />
          <span>历史版本</span>
          <span className={s.tabCount}>{versions.length}</span>
        </button>
      </div>

      {indexError ? (
        <div className={s.sideEmpty} data-tone="error">
          读取预设和历史版本失败：{indexError}
        </div>
      ) : activeTab === "presets" ? (
        <div className={s.sideBody}>
          <div className={s.sideIntro}>
            <p>常用方案，随时切换</p>
            <Button
              type="button"
              variant="outline"
              size="xs"
              leadingIcon={<CtrlPlusIcon size={12} />}
              onClick={onCreatePreset}
            >
              新建
            </Button>
          </div>

          {presets.length === 0 ? (
            <div className={s.sideEmpty}>
              暂无预设，可保存当前人格或从人格库收藏
            </div>
          ) : (
            <ul className={s.itemList} aria-label="人格预设">
              {presets.map((preset) => {
                const active = currentHash !== null && preset.hash === currentHash;
                return (
                  <li key={preset.id} className={s.item} data-active={active ? "true" : undefined}>
                    <button
                      type="button"
                      className={s.itemMain}
                      onClick={() => onViewPreset(preset)}
                    >
                      <span className={s.itemTitle}>
                        <strong>{preset.name}</strong>
                        {active && (
                          <Badge tone="neutral" variant="soft" size="sm">
                            使用中
                          </Badge>
                        )}
                      </span>
                      <span className={s.itemMeta}>
                        {formatChars(preset.chars)} · {formatSoulTime(preset.updatedAt)}
                        {preset.origin?.kind === "market" ? " · 人格库" : ""}
                      </span>
                    </button>
                    <div className={s.itemActions}>
                      {!active && (
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          disabled={busy}
                          onClick={() => onSwitchPreset(preset)}
                        >
                          切换
                        </Button>
                      )}
                      <Popover.Root>
                        <Popover.Trigger asChild>
                          <button
                            type="button"
                            className={s.iconButton}
                            aria-label={`${preset.name} 的更多操作`}
                          >
                            <ChatMoreIcon size={16} />
                          </button>
                        </Popover.Trigger>
                        <Popover.Portal>
                          <Popover.Content
                            className={s.menu}
                            align="end"
                            side="bottom"
                            sideOffset={4}
                            role="menu"
                          >
                            <Popover.Close asChild>
                              <button type="button" role="menuitem" onClick={() => onViewPreset(preset)}>
                                <UiEyeIcon size={12} /> 查看内容
                              </button>
                            </Popover.Close>
                            <Popover.Close asChild>
                              <button type="button" role="menuitem" onClick={() => onOverwritePreset(preset)}>
                                <ImRefreshIcon size={12} /> 用当前内容更新
                              </button>
                            </Popover.Close>
                            <Popover.Close asChild>
                              <button type="button" role="menuitem" onClick={() => onRenamePreset(preset)}>
                                <ChatEditIcon size={12} /> 重命名
                              </button>
                            </Popover.Close>
                            <Popover.Close asChild>
                              <button type="button" role="menuitem" onClick={() => onDuplicatePreset(preset)}>
                                <ChatCopyIcon size={12} /> 复制一份
                              </button>
                            </Popover.Close>
                            <div className={s.menuSep} />
                            <Popover.Close asChild>
                              <button
                                type="button"
                                role="menuitem"
                                data-tone="danger"
                                onClick={() => onDeletePreset(preset)}
                              >
                                <ChatDeleteIcon size={12} /> 删除
                              </button>
                            </Popover.Close>
                          </Popover.Content>
                        </Popover.Portal>
                      </Popover.Root>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : (
        <div className={s.sideBody}>
          {versions.length === 0 ? (
            <div className={s.sideEmpty}>
              暂无历史版本，每次保存或切换时自动留存
            </div>
          ) : (
            <ol className={s.itemList} aria-label="历史版本">
              {versions.map((version) => {
                const isCurrent = version.id === currentVersionId;
                return (
                  <li key={version.id} className={s.item} data-active={isCurrent ? "true" : undefined}>
                    <button
                      type="button"
                      className={s.itemMain}
                      onClick={() => onOpenVersion(version)}
                    >
                      <span className={s.itemTitle}>
                        <strong>{formatSoulTime(version.createdAt)}</strong>
                        <Badge tone="neutral" variant="soft" size="sm">
                          {SOUL_SOURCE_LABELS[version.source]}
                        </Badge>
                        {isCurrent && (
                          <Badge tone="neutral" variant="outline" size="sm">
                            当前
                          </Badge>
                        )}
                      </span>
                      {version.note && <span className={s.itemNote}>{version.note}</span>}
                      <span className={s.itemMeta}>{formatChars(version.chars)}</span>
                    </button>
                  </li>
                );
              })}
            </ol>
          )}
          <p className={s.sideFoot}>保留最近 {SOUL_MAX_VERSIONS} 个版本</p>
        </div>
      )}

      {isLocalStore && (
        <p className={s.sideFoot}>预设和历史版本暂存在当前窗口本地存储中。</p>
      )}
    </aside>
  );
}

export interface SoulDiffDialogProps {
  open: boolean;
  onClose(): void;
  eyebrow: string;
  title: string;
  meta?: ReactNode;
  loading?: boolean;
  error?: string | null;
  content: string | null;
  compareTo: string | null;
  compareLabel: string;
  contentLabel: string;
  actions?: ReactNode;
}

export function SoulDiffDialog({
  open,
  onClose,
  eyebrow,
  title,
  meta,
  loading,
  error,
  content,
  compareTo,
  compareLabel,
  contentLabel,
  actions,
}: SoulDiffDialogProps) {
  const [view, setView] = useState<"diff" | "full">("diff");

  useEffect(() => {
    if (open) setView(compareTo === null ? "full" : "diff");
  }, [open, compareTo]);

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content className={s.contentDialog} aria-describedby="soul-diff-meta">
          <header className={s.contentHead}>
            <div>
              <span className={s.eyebrow}>{eyebrow}</span>
              <Dialog.Title>{title}</Dialog.Title>
              <Dialog.Description id="soul-diff-meta" asChild>
                <div className={s.contentMeta}>{meta}</div>
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button type="button" className={s.iconButton} aria-label="关闭">
                <CtrlCloseIcon size={16} />
              </button>
            </Dialog.Close>
          </header>

          {compareTo !== null && (
            <div className={s.viewSwitch} role="tablist" aria-label="查看方式">
              <button
                type="button"
                role="tab"
                aria-selected={view === "diff"}
                data-active={view === "diff" ? "true" : undefined}
                onClick={() => setView("diff")}
              >
                对比差异
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={view === "full"}
                data-active={view === "full" ? "true" : undefined}
                onClick={() => setView("full")}
              >
                完整内容
              </button>
            </div>
          )}

          <div className={s.contentBody}>
            {loading ? (
              <div className={s.contentState}>正在读取…</div>
            ) : error ? (
              <div className={s.contentState} data-tone="error">
                {error}
              </div>
            ) : content === null ? (
              <div className={s.contentState}>找不到这份内容，可能已被清理。</div>
            ) : view === "diff" && compareTo !== null ? (
              <SoulDiffView
                before={compareTo}
                after={content}
                beforeLabel={compareLabel}
                afterLabel={contentLabel}
              />
            ) : (
              <pre className={s.fullText}>{content || "（空）"}</pre>
            )}
          </div>

          {actions && <footer className={s.contentFooter}>{actions}</footer>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
