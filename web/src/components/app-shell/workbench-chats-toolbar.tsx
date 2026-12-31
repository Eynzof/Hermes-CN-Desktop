import { getShortcutHint } from "@/lib/shortcut-registry";
import { ariaShortcut } from "@/lib/keymap";
import { SidebarToggle } from "./sidebar-toggle";
import { isImeComposingKeyboardEvent } from "@/lib/shortcut-keys";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ChatArchiveIcon,
  ChatSearchIcon,
  CtrlCloseIcon,
  ImChatMultiIcon,
  ImDesktopIcon,
  NavHistoryIcon,
  NavNewChatIcon,
} from "@hermes/icons";
import type {
  WorkbenchDisplayMode,
  WorkbenchSortMode,
} from "@/lib/workbench-view-prefs";
import type {
  WorkbenchChannelOption,
  WorkbenchOriginFilter,
  WorkbenchSessionTypeFilter,
  WorkbenchStatusFilter,
} from "./workbench-chat-helpers";
import { WorkbenchFilterPopover } from "./workbench-filter-popover";
import t from "./workbench-chats-toolbar.module.css";

const ORIGIN_OPTIONS: ReadonlyArray<{
  id: WorkbenchOriginFilter;
  label: string;
  icon?: typeof ImDesktopIcon;
}> = [
  { id: "all", label: "全部" },
  { id: "local", label: "本机", icon: ImDesktopIcon },
  { id: "im", label: "消息平台", icon: ImChatMultiIcon },
];

export interface WorkbenchChatsToolbarProps {
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  statusFilter: WorkbenchStatusFilter;
  onStatusFilterChange: (next: WorkbenchStatusFilter) => void;
  sessionTypeFilter?: WorkbenchSessionTypeFilter;
  onSessionTypeFilterChange?: (next: WorkbenchSessionTypeFilter) => void;
  showOriginFilter?: boolean;
  originFilter?: WorkbenchOriginFilter;
  onOriginFilterChange?: (next: WorkbenchOriginFilter) => void;
  channelFilter?: string | null;
  onChannelFilterChange?: (next: string | null) => void;
  availableChannels?: readonly WorkbenchChannelOption[];
  displayMode: WorkbenchDisplayMode;
  onDisplayModeChange: (mode: WorkbenchDisplayMode) => void;
  sortMode: WorkbenchSortMode;
  onSortModeChange: (mode: WorkbenchSortMode) => void;
  liveCounts: { running: number; needsHuman: number; total: number };
}

export function WorkbenchChatsToolbar({
  searchQuery,
  onSearchQueryChange,
  statusFilter,
  onStatusFilterChange,
  sessionTypeFilter,
  onSessionTypeFilterChange,
  showOriginFilter = false,
  originFilter = "all",
  onOriginFilterChange,
  channelFilter = null,
  onChannelFilterChange,
  availableChannels,
  displayMode,
  onDisplayModeChange,
  sortMode,
  onSortModeChange,
  liveCounts,
}: WorkbenchChatsToolbarProps) {
  const navigate = useNavigate();
  const [searchOpen, setSearchOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const isSearchVisible = searchOpen || searchQuery.length > 0;

  useEffect(() => {
    if (searchOpen) {
      searchInputRef.current?.focus();
    }
  }, [searchOpen]);

  const toggleSearch = () => {
    if (isSearchVisible) {
      if (searchQuery) onSearchQueryChange("");
      setSearchOpen(false);
    } else {
      setSearchOpen(true);
    }
  };

  return (
    <>
      <div className={t.chatToolbar} data-testid="workbench-chats-toolbar">
        <button
          type="button"
          className={t.newChatBtn}
          aria-label="新建对话"
          title={"新建对话（" + getShortcutHint("nav.new-chat") + "）"}
          aria-keyshortcuts={ariaShortcut("nav.new-chat")}
          onClick={() => navigate("/")}
        >
          <NavNewChatIcon size={16} aria-hidden="true" />
          <span>新建对话</span>
        </button>

        <div className={t.toolbarActions}>
          <button
            type="button"
            className={t.toolbarIconBtn}
            data-testid="workbench-history-btn"
            aria-label="全部历史"
            title="全部历史"
            onClick={() => navigate("/history")}
          >
            <NavHistoryIcon size={16} aria-hidden="true" />
          </button>

          <button
            type="button"
            className={t.toolbarIconBtn}
            data-testid="workbench-search-toggle"
            data-active={isSearchVisible ? "true" : undefined}
            aria-label="搜索对话"
            aria-expanded={isSearchVisible}
            title="搜索对话"
            onClick={toggleSearch}
          >
            <ChatSearchIcon size={16} aria-hidden="true" />
          </button>

          <SidebarToggle className={t.toolbarIconBtn} />
          <WorkbenchFilterPopover
            displayMode={displayMode}
            onDisplayModeChange={onDisplayModeChange}
            sortMode={sortMode}
            onSortModeChange={onSortModeChange}
            statusFilter={statusFilter}
            onStatusFilterChange={onStatusFilterChange}
            sessionTypeFilter={sessionTypeFilter}
            onSessionTypeFilterChange={onSessionTypeFilterChange}
            channelFilter={channelFilter}
            onChannelFilterChange={onChannelFilterChange}
            availableChannels={availableChannels}
            liveCounts={liveCounts}
          />
        </div>
      </div>

      {showOriginFilter && onOriginFilterChange ? (
        <div className={t.originFilterWrap} data-testid="workbench-origin-filter">
          <div className={t.originSegmented} role="radiogroup" aria-label="来源分类">
            {ORIGIN_OPTIONS.map((option) => {
              const active = originFilter === option.id;
              const Icon = option.icon;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={t.originSegBtn}
                  data-origin-filter={option.id}
                  data-active={active ? "true" : undefined}
                  onClick={() => onOriginFilterChange(option.id)}
                >
                  {Icon ? (
                    <Icon size={12} className={t.originSegIcon} aria-hidden="true" />
                  ) : null}
                  <span>{option.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {isSearchVisible ? (
        <div className={t.inlineSearchWrap}>
          <div className={t.searchBox}>
            <ChatSearchIcon size={12} className={t.searchIcon} aria-hidden="true" />
            <input
              ref={searchInputRef}
              type="search"
              className={t.searchInput}
              value={searchQuery}
              onChange={(event) => onSearchQueryChange(event.target.value)}
              onKeyDown={(event) => {
                if (isImeComposingKeyboardEvent(event)) return;
                if (event.key === "Escape") {
                  event.preventDefault();
                  if (searchQuery) {
                    onSearchQueryChange("");
                  } else {
                    setSearchOpen(false);
                  }
                }
              }}
              placeholder="搜索对话、文件夹或模型…"
              aria-label="筛选对话"
              data-testid="workbench-session-search"
            />
            {searchQuery ? (
              <button
                type="button"
                className={t.searchClear}
                aria-label="清空筛选"
                onClick={() => onSearchQueryChange("")}
              >
                <CtrlCloseIcon size={12} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}

export function WorkbenchArchivedBanner({
  count,
  onBack,
}: {
  count: number;
  onBack: () => void;
}) {
  return (
    <div className={t.archivedBanner} data-testid="workbench-archived-banner">
      <span className={t.archivedBannerTitle}>
        <ChatArchiveIcon size={12} aria-hidden="true" />
        <span>已归档会话</span>
        <span className={t.archivedCount}>{count}</span>
      </span>
      <button type="button" className={t.archivedBackBtn} onClick={onBack}>
        返回全部
      </button>
    </div>
  );
}
