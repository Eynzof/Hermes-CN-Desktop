import { useCallback, useState } from "react";
import { CtrlCloseIcon, CtrlPlusIcon } from "@hermes/icons";
import type { TerminalTabState } from "@/stores/terminal";
import { isImeKeyEvent } from "./terminal-ime";
import s from "./terminal-workspace.module.css";

export interface TerminalTabStripProps {
  tabs: readonly TerminalTabState[];
  activeTabId: string | null;
  activeProfile: string | null;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onRenameTab: (tabId: string, customTitle: string | null) => void;
  onCreateTab: () => void;
}

export function TerminalTabStrip({
  tabs,
  activeTabId,
  activeProfile,
  onSelectTab,
  onCloseTab,
  onRenameTab,
  onCreateTab,
}: TerminalTabStripProps) {
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  const commitRename = useCallback(
    (tabId: string) => {
      const trimmed = renameDraft.trim();
      onRenameTab(tabId, trimmed || null);
      setRenamingTabId(null);
    },
    [onRenameTab, renameDraft],
  );

  return (
    <>
      <div className={s.tabsTrack} role="tablist" aria-label="终端标签">
        {tabs.map((tab) => {
          const isSelected = activeTabId === tab.id;
          const displayTitle = tab.customTitle || tab.title;
          const mismatch = Boolean(
            tab.profile && activeProfile && tab.profile !== activeProfile,
          );

          return (
            <div
              key={tab.id}
              className={s.termTab}
              role="tab"
              aria-selected={isSelected}
              data-active={isSelected ? "true" : undefined}
              data-testid={`terminal-tab-${tab.id}`}
            >
              {renamingTabId === tab.id ? (
                <input
                  type="text"
                  className={s.tabRenameInput}
                  value={renameDraft}
                  autoFocus
                  aria-label="重命名终端标签"
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onBlur={() => commitRename(tab.id)}
                  onKeyDown={(e) => {
                    if (isImeKeyEvent(e.nativeEvent)) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commitRename(tab.id);
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setRenamingTabId(null);
                    }
                  }}
                />
              ) : (
                <button
                  type="button"
                  className={s.tabSelect}
                  onClick={() => onSelectTab(tab.id)}
                  onDoubleClick={() => {
                    setRenamingTabId(tab.id);
                    setRenameDraft(displayTitle);
                  }}
                  title={tab.cwd ? `${displayTitle} (${tab.cwd})` : displayTitle}
                >
                  <span className={s.statusDot} data-status={tab.status} aria-hidden="true" />
                  <span className={s.tabTitle}>{displayTitle}</span>
                  {mismatch && tab.profile ? (
                    <span
                      className={s.profileBadge}
                      title={`此标签运行在档案 ${tab.profile}`}
                    >
                      {tab.profile}
                    </span>
                  ) : null}
                  {tab.status === "closed" && tab.exitCode !== null ? (
                    <span
                      className={s.exitBadge}
                      data-failed={tab.exitCode !== 0 ? "true" : undefined}
                    >
                      退出 {tab.exitCode}
                    </span>
                  ) : null}
                </button>
              )}

              {tabs.length > 1 || tab.status === "closed" ? (
                <button
                  type="button"
                  className={s.tabCloseBtn}
                  data-testid={`terminal-tab-close-${tab.id}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.id);
                  }}
                  title="关闭标签并结束进程"
                  aria-label={`关闭标签 ${displayTitle}`}
                >
                  <CtrlCloseIcon size={12} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          );
        })}
      </div>

      <button
        type="button"
        className={s.iconBtn}
        data-testid="terminal-new-tab-btn"
        onClick={onCreateTab}
        title="新建终端标签"
        aria-label="新建终端标签"
      >
        <CtrlPlusIcon size={12} aria-hidden="true" />
      </button>
    </>
  );
}
