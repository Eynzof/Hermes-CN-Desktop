import { useEffect, useRef, useState } from "react";
import { Dialog } from "@hermes/shared-ui";
import {
  CtrlChevronDownIcon,
  CtrlChevronRightIcon,
  CtrlCloseIcon,
} from "@hermes/icons";
import type {
  SessionFolder,
  SessionFolderColor,
  SessionFolderIcon,
} from "@/lib/session-folders";
import { WorkspacePickerModal } from "@/components/composer/workspace-picker";
import { useFloatingSidebarLock } from "./floating-sidebar-context";
import {
  FOLDER_COLOR_OPTIONS,
  FOLDER_ICON_OPTIONS,
  abbreviateFolderCwd,
  folderColorVar,
} from "./folder-visuals";
import s from "./folder-modal.module.css";

export interface FolderModalResult {
  name: string;
  color: SessionFolderColor;
  icon: SessionFolderIcon;
  defaultCwd: string | null;
}

export interface FolderModalProps {
  open: boolean;
  mode: "create" | "edit";
  folder?: SessionFolder | null;
  initialAdvancedOpen?: boolean;
  onClose: () => void;
  onSubmit: (result: FolderModalResult) => void;
}

export function FolderModal({
  open,
  mode,
  folder,
  initialAdvancedOpen = false,
  onClose,
  onSubmit,
}: FolderModalProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(folder?.name ?? "");
  const [color, setColor] = useState<SessionFolderColor>(folder?.color ?? "neutral");
  const [icon, setIcon] = useState<SessionFolderIcon>(folder?.icon ?? "folder");
  const [defaultCwd, setDefaultCwd] = useState(folder?.defaultCwd ?? "");
  const [advancedOpen, setAdvancedOpen] = useState(
    initialAdvancedOpen || Boolean(folder?.defaultCwd),
  );
  const [pickerOpen, setPickerOpen] = useState(false);
  const [error, setError] = useState("");

  useFloatingSidebarLock("workbench-folder-modal", open || pickerOpen);

  useEffect(() => {
    if (!open) return;
    setName(folder?.name ?? "");
    setColor(folder?.color ?? "neutral");
    setIcon(folder?.icon ?? "folder");
    setDefaultCwd(folder?.defaultCwd ?? "");
    setAdvancedOpen(initialAdvancedOpen || Boolean(folder?.defaultCwd));
    setError("");
  }, [folder, initialAdvancedOpen, open]);

  if (!open) return null;

  const handleSubmit = (event?: React.FormEvent) => {
    event?.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError("请输入文件夹名称");
      inputRef.current?.focus();
      return;
    }
    onSubmit({
      name: trimmed,
      color,
      icon,
      defaultCwd: defaultCwd.trim() || null,
    });
  };

  const handleBrowseDirectory = async () => {
    const nativePicker =
      typeof window !== "undefined" ? window.hermesDesktop?.pickDirectory : undefined;
    if (nativePicker) {
      try {
        const result = await nativePicker();
        if (!result.canceled && result.paths[0]) {
          setDefaultCwd(result.paths[0]);
          return;
        }
        return;
      } catch {
        // Fall through to modal directory picker.
      }
    }
    setPickerOpen(true);
  };

  const titleText =
    mode === "create"
      ? "新建文件夹"
      : initialAdvancedOpen
        ? "文件夹设置"
        : "编辑文件夹";

  return (
    <>
      <Dialog.Root
        open={open}
        onOpenChange={(next) => {
          if (!next && !pickerOpen) onClose();
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className={s.backdrop} />
          <Dialog.Content
            className={s.modal}
            data-testid="workbench-folder-modal"
            aria-describedby={undefined}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              inputRef.current?.focus();
              inputRef.current?.select();
            }}
          >
            <div className={s.header}>
              <Dialog.Title asChild>
                <h2 className={s.title}>{titleText}</h2>
              </Dialog.Title>
              <button
                type="button"
                className={s.closeBtn}
                aria-label="关闭文件夹弹窗"
                onClick={onClose}
              >
                <CtrlCloseIcon size={16} aria-hidden="true" />
              </button>
            </div>

            <form className={s.field} onSubmit={handleSubmit}>
              <input
                ref={inputRef}
                type="text"
                className={s.input}
                data-testid="folder-modal-name-input"
                value={name}
                maxLength={40}
                placeholder="例如：产品研究、本周重点、个人理财…"
                aria-label="文件夹名称"
                onChange={(event) => {
                  setName(event.target.value);
                  if (error) setError("");
                }}
              />
              {error ? <div className={s.error}>{error}</div> : null}

              <div className={s.appearanceRow}>
                <div className={s.pickerGroup} role="radiogroup" aria-label="文件夹颜色">
                  <span className={s.pickerLabel}>颜色</span>
                  <div className={s.colorList}>
                    {FOLDER_COLOR_OPTIONS.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        role="radio"
                        aria-checked={color === item.id}
                        aria-label={`颜色：${item.label}`}
                        title={item.label}
                        className={s.colorBtn}
                        data-selected={color === item.id ? "true" : undefined}
                        data-folder-color={item.id}
                        onClick={() => setColor(item.id)}
                      >
                        <span
                          className={s.colorDot}
                          style={{ background: item.cssVar }}
                          aria-hidden="true"
                        />
                      </button>
                    ))}
                  </div>
                </div>

                <div className={s.pickerGroup} role="radiogroup" aria-label="文件夹图标">
                  <span className={s.pickerLabel}>图标</span>
                  <div className={s.iconList}>
                    {FOLDER_ICON_OPTIONS.map((item) => {
                      const IconComponent = item.component;
                      const selected = icon === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          aria-label={`图标：${item.label}`}
                          title={item.label}
                          className={s.iconBtn}
                          data-selected={selected ? "true" : undefined}
                          data-folder-icon={item.id}
                          style={selected ? { color: folderColorVar(color) } : undefined}
                          onClick={() => setIcon(item.id)}
                        >
                          <IconComponent size={16} aria-hidden="true" />
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className={s.advancedBox}>
                <button
                  type="button"
                  className={s.advancedToggle}
                  aria-expanded={advancedOpen}
                  data-testid="folder-modal-advanced-toggle"
                  onClick={() => setAdvancedOpen((prev) => !prev)}
                >
                  <span className={s.advancedToggleLeft}>
                    {advancedOpen ? (
                      <CtrlChevronDownIcon size={12} aria-hidden="true" />
                    ) : (
                      <CtrlChevronRightIcon size={12} aria-hidden="true" />
                    )}
                    <span>高级：关联默认工作目录（可选，默认不绑定）</span>
                  </span>
                  <span className={s.advancedStatus}>
                    {defaultCwd.trim() ? abbreviateFolderCwd(defaultCwd) : "未绑定"}
                  </span>
                </button>
                {advancedOpen ? (
                  <div className={s.advancedBody}>
                    <div className={s.cwdRow}>
                      <input
                        type="text"
                        className={s.cwdInput}
                        data-testid="folder-modal-cwd-input"
                        value={defaultCwd}
                        placeholder="留空则不绑定目录，如 ~/projects/hermes"
                        aria-label="默认工作目录"
                        onChange={(event) => setDefaultCwd(event.target.value)}
                      />
                      <button
                        type="button"
                        className={s.cwdActionBtn}
                        onClick={() => void handleBrowseDirectory()}
                      >
                        浏览…
                      </button>
                      {defaultCwd.trim() ? (
                        <button
                          type="button"
                          className={s.cwdActionBtn}
                          onClick={() => setDefaultCwd("")}
                        >
                          清除
                        </button>
                      ) : null}
                    </div>
                    <p className={s.cwdHint}>
                      仅影响在此文件夹新建对话时的预填目录；把已有对话拖入或移出文件夹永远不会改动它的工作目录。
                    </p>
                  </div>
                ) : null}
              </div>

              <div className={s.footer}>
                <button type="button" className={s.cancelBtn} onClick={onClose}>
                  取消
                </button>
                <button
                  type="submit"
                  className={s.submitBtn}
                  data-testid="folder-modal-submit"
                  disabled={!name.trim()}
                >
                  {mode === "create" ? "创建文件夹" : "保存"}
                </button>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {pickerOpen ? (
        <WorkspacePickerModal
          open={pickerOpen}
          initialPath={defaultCwd.trim() || undefined}
          onConfirm={(absPath) => {
            setDefaultCwd(absPath);
            setPickerOpen(false);
          }}
          onCancel={() => setPickerOpen(false)}
        />
      ) : null}
    </>
  );
}

export interface FolderDeleteModalProps {
  folder: SessionFolder | null;
  sessionCount: number;
  onClose: () => void;
  onConfirm: () => void;
}

export function FolderDeleteModal({
  folder,
  sessionCount,
  onClose,
  onConfirm,
}: FolderDeleteModalProps) {
  useFloatingSidebarLock("workbench-folder-delete-modal", folder !== null);
  if (!folder) return null;

  return (
    <Dialog.Root
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={s.backdrop} />
        <Dialog.Content
          className={s.modal}
          data-testid="workbench-folder-delete-modal"
          aria-describedby={undefined}
        >
          <div className={s.header}>
            <Dialog.Title asChild>
              <h2 className={s.title}>删除文件夹「{folder.name}」？</h2>
            </Dialog.Title>
            <button
              type="button"
              className={s.closeBtn}
              aria-label="关闭确认框"
              onClick={onClose}
            >
              <CtrlCloseIcon size={16} aria-hidden="true" />
            </button>
          </div>
          <p className={s.deleteDesc}>
            {sessionCount > 0
              ? `仅移除文件夹本身，其中的 ${sessionCount} 个对话会自动回到下方「最近对话」时间线，对话历史、记忆与磁盘目录均不受任何影响。`
              : "仅移除此空文件夹本身，不会影响任何对话或本地目录。"}
          </p>
          <div className={s.footer}>
            <button type="button" className={s.cancelBtn} onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className={s.dangerBtn}
              data-testid="folder-delete-confirm"
              onClick={onConfirm}
            >
              删除文件夹
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
