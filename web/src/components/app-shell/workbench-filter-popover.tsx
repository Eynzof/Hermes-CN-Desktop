import { useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ChatArchiveIcon,
  CtrlCheckIcon,
  CtrlChevronRightIcon,
  DocFilterIcon,
  ImMobileIcon,
  ImPlatformIcon,
  NavHistoryIcon,
  resolveImPlatform,
} from "@hermes/icons";
import { Popover } from "@hermes/shared-ui";
import type {
  WorkbenchDisplayMode,
  WorkbenchSortMode,
} from "@/lib/workbench-view-prefs";
import type {
  WorkbenchChannelOption,
  WorkbenchSessionTypeFilter,
  WorkbenchStatusFilter,
} from "./workbench-chat-helpers";
import s from "./workbench-filter-popover.module.css";

export interface WorkbenchFilterPopoverProps {
  displayMode: WorkbenchDisplayMode;
  onDisplayModeChange: (mode: WorkbenchDisplayMode) => void;
  sortMode: WorkbenchSortMode;
  onSortModeChange: (mode: WorkbenchSortMode) => void;
  statusFilter: WorkbenchStatusFilter;
  onStatusFilterChange: (filter: WorkbenchStatusFilter) => void;
  sessionTypeFilter?: WorkbenchSessionTypeFilter;
  onSessionTypeFilterChange?: (filter: WorkbenchSessionTypeFilter) => void;
  channelFilter?: string | null;
  onChannelFilterChange?: (channel: string | null) => void;
  availableChannels?: readonly WorkbenchChannelOption[];
  liveCounts: { running: number; needsHuman: number; total: number };
}

const SESSION_TYPE_OPTIONS: ReadonlyArray<{
  id: WorkbenchSessionTypeFilter;
  label: string;
}> = [
  { id: "all", label: "全部" },
  { id: "regular", label: "普通" },
  { id: "bot", label: "智能体" },
];

const STATUS_OPTIONS: ReadonlyArray<{
  id: Exclude<WorkbenchStatusFilter, "archived">;
  label: string;
}> = [
  { id: "all", label: "全部会话" },
  { id: "active", label: "进行中" },
  { id: "needs_human", label: "需确认" },
];

export function WorkbenchFilterPopover({
  displayMode,
  onDisplayModeChange,
  sortMode,
  onSortModeChange,
  statusFilter,
  onStatusFilterChange,
  sessionTypeFilter = "all",
  onSessionTypeFilterChange,
  channelFilter = null,
  onChannelFilterChange,
  availableChannels,
  liveCounts,
}: WorkbenchFilterPopoverProps) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);

  const hasNonDefaultSetting =
    displayMode !== "standard" ||
    sortMode !== "manual" ||
    statusFilter !== "all" ||
    sessionTypeFilter !== "all" ||
    channelFilter !== null;

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={s.trigger}
          data-testid="workbench-filter-trigger"
          data-active={open || hasNonDefaultSetting ? "true" : undefined}
          aria-label="筛选与显示设置"
          title="筛选与显示设置"
        >
          <DocFilterIcon size={16} aria-hidden="true" />
          {hasNonDefaultSetting ? (
            <span
              className={s.activeDot}
              data-testid="workbench-filter-active-dot"
              aria-hidden="true"
            />
          ) : null}
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          className={s.popover}
          data-testid="workbench-filter-popover"
          side="bottom"
          align="end"
          sideOffset={8}
        >
          <div className={s.row}>
            <span className={s.rowLabel}>显示模式</span>
            <div className={s.segmented} role="radiogroup" aria-label="显示模式">
              <button
                type="button"
                role="radio"
                aria-checked={displayMode === "standard"}
                className={s.segBtn}
                data-active={displayMode === "standard" ? "true" : undefined}
                data-display-mode="standard"
                onClick={() => onDisplayModeChange("standard")}
              >
                标准
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={displayMode === "compact"}
                className={s.segBtn}
                data-active={displayMode === "compact" ? "true" : undefined}
                data-display-mode="compact"
                onClick={() => onDisplayModeChange("compact")}
              >
                简洁
              </button>
            </div>
          </div>

          <div className={s.row}>
            <span className={s.rowLabel}>排序方式</span>
            <div className={s.segmented} role="radiogroup" aria-label="排序方式">
              <button
                type="button"
                role="radio"
                aria-checked={sortMode === "manual"}
                className={s.segBtn}
                data-active={sortMode === "manual" ? "true" : undefined}
                data-sort-mode="manual"
                onClick={() => onSortModeChange("manual")}
              >
                手动
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={sortMode === "recent"}
                className={s.segBtn}
                data-active={sortMode === "recent" ? "true" : undefined}
                data-sort-mode="recent"
                onClick={() => onSortModeChange("recent")}
              >
                最近活跃
              </button>
            </div>
          </div>

          {onSessionTypeFilterChange ? (
            <div className={s.row}>
              <span className={s.rowLabel}>会话类型</span>
              <div className={s.segmented} role="radiogroup" aria-label="会话类型">
                {SESSION_TYPE_OPTIONS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="radio"
                    aria-checked={sessionTypeFilter === item.id}
                    className={s.segBtn}
                    data-active={sessionTypeFilter === item.id ? "true" : undefined}
                    data-session-type={item.id}
                    onClick={() => onSessionTypeFilterChange(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <div className={s.statusSection}>
            <span className={s.rowLabel}>状态筛选</span>
            <div className={s.statusPills} role="radiogroup" aria-label="状态筛选">
              {STATUS_OPTIONS.map((item) => {
                const active = statusFilter === item.id;
                const badge =
                  item.id === "active" && liveCounts.running > 0
                    ? liveCounts.running
                    : item.id === "needs_human" && liveCounts.needsHuman > 0
                      ? liveCounts.needsHuman
                      : null;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={s.statusPill}
                    data-filter={item.id}
                    data-active={active ? "true" : undefined}
                    onClick={() => onStatusFilterChange(item.id)}
                  >
                    <span>{item.label}</span>
                    {badge !== null ? (
                      <span
                        className={
                          item.id === "needs_human"
                            ? s.statusBadgeWarn
                            : s.statusBadge
                        }
                      >
                        {badge}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>

          {onChannelFilterChange && availableChannels && availableChannels.length > 0 ? (
            <div className={s.statusSection}>
              <span className={s.rowLabel}>渠道筛选</span>
              <div className={s.channelPills} role="radiogroup" aria-label="渠道筛选">
                <button
                  type="button"
                  role="radio"
                  aria-checked={channelFilter === null}
                  className={s.channelPill}
                  data-channel-filter="all"
                  data-active={channelFilter === null ? "true" : undefined}
                  onClick={() => onChannelFilterChange(null)}
                >
                  全部渠道
                </button>
                {availableChannels.map((channel) => {
                  const active = channelFilter === channel.key;
                  const imBrand = !channel.isMobile ? resolveImPlatform(channel.key) : null;
                  return (
                    <button
                      key={channel.key}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={s.channelPill}
                      data-channel-filter={channel.key}
                      data-active={active ? "true" : undefined}
                      onClick={() => onChannelFilterChange(active ? null : channel.key)}
                    >
                      {channel.isMobile ? (
                        <ImMobileIcon size={12} aria-hidden="true" />
                      ) : imBrand ? (
                        <ImPlatformIcon platform={imBrand} size={12} aria-hidden="true" />
                      ) : null}
                      <span>{channel.label}</span>
                      {channel.count > 0 ? (
                        <span className={s.channelCount}>{channel.count}</span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          <div className={s.divider} role="separator" />

          <button
            type="button"
            className={s.actionRow}
            data-filter="archived"
            data-active={statusFilter === "archived" ? "true" : undefined}
            onClick={() => {
              onStatusFilterChange(statusFilter === "archived" ? "all" : "archived");
              setOpen(false);
            }}
          >
            <span className={s.actionLeft}>
              <ChatArchiveIcon size={16} className={s.actionIcon} aria-hidden="true" />
              <span>已归档</span>
            </span>
            {statusFilter === "archived" ? (
              <CtrlCheckIcon size={12} className={s.actionCheck} aria-hidden="true" />
            ) : (
              <CtrlChevronRightIcon size={12} className={s.actionChevron} aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            className={s.actionRow}
            onClick={() => {
              setOpen(false);
              navigate("/history");
            }}
          >
            <span className={s.actionLeft}>
              <NavHistoryIcon size={16} className={s.actionIcon} aria-hidden="true" />
              <span>全部历史</span>
            </span>
            <CtrlChevronRightIcon size={12} className={s.actionChevron} aria-hidden="true" />
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
