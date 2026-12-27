import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ChatArchiveIcon,
  ChatSearchIcon,
  CtrlCloseIcon,
  NavNewChatIcon,
} from "@hermes/icons";
import type {
  WorkbenchDisplayMode,
  WorkbenchSortMode,
} from "@/lib/workbench-view-prefs";
import { useFloatingSidebarLock } from "./floating-sidebar-context";
import type { WorkbenchStatusFilter } from "./workbench-chat-helpers";
import { WorkbenchFilterPopover } from "./workbench-filter-popover";
import t from "./workbench-chats-toolbar.module.css";

export interface WorkbenchChatsToolbarProps {
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  statusFilter: WorkbenchStatusFilter;
  onStatusFilterChange: (next: WorkbenchStatusFilter) => void;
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
  displayMode,
  onDisplayModeChange,
  sortMode,
  onSortModeChange,
  liveCounts,
}: WorkbenchChatsToolbarProps) {
  const navigate = useNavigate();
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const isSearchVisible = searchOpen || searchQuery.length > 0;

  useFloatingSidebarLock("workbench-search-focus", searchFocused);

  useEffect(() => {
    if (searchOpen) {
      searchInputRef.current?.focus();
    }
  }, [searchOpen]);

  const toggleSearch = () => {
    if (isSearchVisible) {
      if (searchQuery) onSearchQueryChange("");
      setSearchOpen(false);
      setSearchFocused(false);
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
          onClick={() => navigate("/")}
        >
          <NavNewChatIcon size={16} aria-hidden="true" />
          <span>新建对话</span>
        </button>

        <div className={t.toolbarActions}>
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

          <WorkbenchFilterPopover
            displayMode={displayMode}
            onDisplayModeChange={onDisplayModeChange}
            sortMode={sortMode}
            onSortModeChange={onSortModeChange}
            statusFilter={statusFilter}
            onStatusFilterChange={onStatusFilterChange}
            liveCounts={liveCounts}
          />
        </div>
      </div>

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
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setSearchFocused(false)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  if (searchQuery) {
                    onSearchQueryChange("");
                  } else {
                    setSearchOpen(false);
                    setSearchFocused(false);
                  }
                }
              }}
              placeholder="搜索对话、模型或 ID…"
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
