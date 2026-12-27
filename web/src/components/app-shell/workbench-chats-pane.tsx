import type { ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  ChatSearchIcon,
  CtrlChevronDownIcon,
  CtrlChevronRightIcon,
  CtrlCloseIcon,
  CtrlPlusIcon,
  DocFolderIcon,
  DocFolderOpenIcon,
  NavHistoryIcon,
  NavProjectIcon,
} from "@hermes/icons";
import type { SessionSummary } from "@hermes/protocol";
import { isSessionActiveStatus, type SessionVisualState } from "@/lib/session-activity";
import { workspaceProjectRoute, type WorkspaceProject } from "@/lib/workspaces";
import type {
  ProjectSessionGroup,
  WorkbenchStatusFilter,
} from "./workbench-chat-helpers";
import s from "./workbench-sidebar.module.css";

const STATUS_FILTERS: ReadonlyArray<{ id: WorkbenchStatusFilter; label: string }> = [
  { id: "all", label: "全部" },
  { id: "active", label: "进行中" },
  { id: "needs_human", label: "需确认" },
  { id: "archived", label: "已归档" },
];

export interface RenderRowOptions {
  pinnedCompleted?: boolean;
  allowQuickArchive?: boolean;
  menuDisabled?: boolean;
  groupedUnderProject?: boolean;
  allowMove?: boolean;
}

export interface WorkbenchChatsPaneProps {
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  statusFilter: WorkbenchStatusFilter;
  onStatusFilterChange: (next: WorkbenchStatusFilter) => void;
  isFilteredView: boolean;
  filteredSessions: SessionSummary[];
  active: SessionSummary[];
  pinned: SessionSummary[];
  projectGroups: ProjectSessionGroup[];
  ungrouped: SessionSummary[];
  pinnedProjects: WorkspaceProject[];
  collapsedProjects: ReadonlySet<string>;
  onToggleProjectCollapsed: (key: string) => void;
  onToggleAllProjects: () => void;
  pinnedSessionIds: ReadonlySet<string>;
  visualStateOf: (sess: SessionSummary) => SessionVisualState;
  liveCounts: { running: number; needsHuman: number; total: number };
  totalSessionCount: number;
  renderRow: (sess: SessionSummary, opts?: RenderRowOptions) => ReactNode;
}

export function WorkbenchChatsPane({
  searchQuery,
  onSearchQueryChange,
  statusFilter,
  onStatusFilterChange,
  isFilteredView,
  filteredSessions,
  active,
  pinned,
  projectGroups,
  ungrouped,
  pinnedProjects,
  collapsedProjects,
  onToggleProjectCollapsed,
  onToggleAllProjects,
  pinnedSessionIds,
  visualStateOf,
  liveCounts,
  totalSessionCount,
  renderRow,
}: WorkbenchChatsPaneProps) {
  const navigate = useNavigate();
  const location = useLocation();

  const allProjectsCollapsed =
    projectGroups.length > 0 && projectGroups.every((group) => collapsedProjects.has(group.key));

  const handleLivePillClick = () => {
    if (statusFilter === "active" || statusFilter === "needs_human") {
      onStatusFilterChange("all");
      return;
    }
    onStatusFilterChange(liveCounts.running > 0 ? "active" : "needs_human");
  };

  const livePillText =
    liveCounts.running > 0 && liveCounts.needsHuman > 0
      ? `运行中 ${liveCounts.running} · 待确认 ${liveCounts.needsHuman}`
      : liveCounts.running > 0
        ? `${liveCounts.running} 个进行中`
        : `${liveCounts.needsHuman} 个待确认`;

  return (
    <div className={s.paneBody} data-testid="workbench-chats-pane">
      <div className={s.paneHeader}>
        <h2 className={s.paneTitle}>对话</h2>
        <div className={s.paneHeaderActions}>
          <button
            type="button"
            className={s.headerPrimaryBtn}
            aria-label="新建对话"
            onClick={() => navigate("/")}
          >
            <CtrlPlusIcon size={12} aria-hidden="true" />
            <span>新建对话</span>
          </button>
          <button
            type="button"
            className={s.headerIconBtn}
            data-active={location.pathname.startsWith("/history") ? "true" : undefined}
            aria-label="对话历史"
            title="全部历史"
            onClick={() => navigate("/history")}
          >
            <NavHistoryIcon size={16} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className={s.controls}>
        <div className={s.searchBox}>
          <ChatSearchIcon size={12} className={s.searchIcon} aria-hidden="true" />
          <input
            type="search"
            className={s.searchInput}
            value={searchQuery}
            onChange={(event) => onSearchQueryChange(event.target.value)}
            placeholder="搜索对话、模型或 ID…"
            aria-label="筛选对话"
            data-testid="workbench-session-search"
          />
          {searchQuery ? (
            <button
              type="button"
              className={s.searchClear}
              aria-label="清空筛选"
              onClick={() => onSearchQueryChange("")}
            >
              <CtrlCloseIcon size={12} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <div className={s.filterBar} role="group" aria-label="按状态筛选对话">
          {STATUS_FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={s.filterPill}
              data-filter={item.id}
              data-active={statusFilter === item.id ? "true" : undefined}
              aria-pressed={statusFilter === item.id}
              onClick={() => onStatusFilterChange(item.id)}
            >
              <span>{item.label}</span>
              {item.id === "active" && liveCounts.running > 0 ? (
                <span className={s.filterCount}>{liveCounts.running}</span>
              ) : null}
              {item.id === "needs_human" && liveCounts.needsHuman > 0 ? (
                <span className={s.filterCountWarn}>{liveCounts.needsHuman}</span>
              ) : null}
            </button>
          ))}
        </div>
      </div>

      <div className={s.scrollY}>
        {isFilteredView ? (
          <section className={s.section}>
            <div className={s.sectionHeaderRow}>
              <h2 className={s.workbenchHeading}>
                <span>筛选结果</span>
                <span className={s.labelNum}>{filteredSessions.length}</span>
              </h2>
              <button
                type="button"
                className={s.sectionAction}
                onClick={() => {
                  onSearchQueryChange("");
                  onStatusFilterChange("all");
                }}
              >
                重置
              </button>
            </div>
            {filteredSessions.length === 0 ? (
              <div className={s.empty}>
                {statusFilter === "archived" ? "还没有已归档对话" : "没有匹配的对话"}
              </div>
            ) : (
              filteredSessions.map((sess) => {
                const vs = visualStateOf(sess);
                const isActive = isSessionActiveStatus(vs.status);
                const isPinned = pinnedSessionIds.has(sess.id);
                return renderRow(sess, {
                  pinnedCompleted: isPinned && vs.status === "completed",
                  allowQuickArchive: !isActive && !isPinned && !sess.archived,
                  menuDisabled: isActive,
                  allowMove: !isActive,
                });
              })
            )}
          </section>
        ) : (
          <>
            {active.length > 0 ? (
              <section className={s.section}>
                <h2 className={s.workbenchHeading}>
                  <span>进行中</span>
                  <span className={s.labelNum}>{active.length}</span>
                </h2>
                {active.map((sess) => renderRow(sess, { menuDisabled: true }))}
              </section>
            ) : null}

            {pinned.length > 0 ? (
              <section className={s.section}>
                <h2 className={s.workbenchHeading}>
                  <span>已置顶</span>
                  <span className={s.labelNum}>{pinned.length}</span>
                </h2>
                {pinned.map((sess) => {
                  const vs = visualStateOf(sess);
                  const isActive = isSessionActiveStatus(vs.status);
                  return renderRow(sess, {
                    pinnedCompleted: vs.status === "completed",
                    menuDisabled: isActive,
                    allowMove: !isActive,
                  });
                })}
              </section>
            ) : null}

            {projectGroups.length > 0 ? (
              <section className={s.section} aria-label="按项目分组">
                <div className={s.sectionHeaderRow}>
                  <h2 className={s.workbenchHeading}>按项目分组</h2>
                  <button
                    type="button"
                    className={s.sectionAction}
                    onClick={onToggleAllProjects}
                  >
                    {allProjectsCollapsed ? "展开" : "折叠"}
                  </button>
                </div>
                {projectGroups.map((group) => {
                  const collapsed = collapsedProjects.has(group.key);
                  return (
                    <div key={group.key} className={s.projectGroup}>
                      <button
                        type="button"
                        className={s.projectGroupHeader}
                        aria-expanded={!collapsed}
                        onClick={() => onToggleProjectCollapsed(group.key)}
                        title={group.name}
                      >
                        <span className={s.projectGroupChevron} aria-hidden="true">
                          {collapsed ? (
                            <CtrlChevronRightIcon size={12} />
                          ) : (
                            <CtrlChevronDownIcon size={12} />
                          )}
                        </span>
                        <span className={s.projectGroupFolder} aria-hidden="true">
                          {collapsed ? (
                            <DocFolderIcon size={12} />
                          ) : (
                            <DocFolderOpenIcon size={12} />
                          )}
                        </span>
                        <span className={s.projectGroupName}>{group.name}</span>
                        <span className={s.projectGroupCount}>{group.sessions.length}</span>
                      </button>
                      {!collapsed ? (
                        <div className={s.projectGroupRows}>
                          {group.sessions.map((sess) =>
                            renderRow(sess, {
                              allowQuickArchive: true,
                              groupedUnderProject: true,
                              allowMove: true,
                            }),
                          )}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </section>
            ) : null}

            {pinnedProjects.length > 0 ? (
              <section className={s.section}>
                <h2 className={s.workbenchHeading}>置顶项目</h2>
                {pinnedProjects.map((proj) => {
                  const target = workspaceProjectRoute(proj);
                  return (
                    <button
                      type="button"
                      key={proj.id}
                      className={s.sideItem}
                      data-active={location.pathname === target ? "true" : undefined}
                      onClick={() => navigate(target)}
                      title={proj.path || proj.name}
                    >
                      <span className={s.sideItemIcon}>
                        <NavProjectIcon size={16} />
                      </span>
                      <span className={s.sideItemLabel}>{proj.name}</span>
                    </button>
                  );
                })}
              </section>
            ) : null}

            <section className={s.section}>
              <div className={s.sectionHeaderRow}>
                <h2 className={s.workbenchHeading}>最近对话</h2>
                <button
                  type="button"
                  className={s.sectionAction}
                  onClick={() => navigate("/history")}
                >
                  全部历史 ›
                </button>
              </div>
              {ungrouped.length === 0 ? (
                projectGroups.length === 0 && active.length === 0 && pinned.length === 0 ? (
                  <div className={s.empty}>还没有对话</div>
                ) : null
              ) : (
                ungrouped.map((sess) =>
                  renderRow(sess, {
                    allowQuickArchive: true,
                    allowMove: true,
                  }),
                )
              )}
            </section>
          </>
        )}
      </div>

      <div className={s.paneFooter} data-testid="workbench-pane-footer">
        {liveCounts.total > 0 ? (
          <button
            type="button"
            className={s.livePill}
            data-testid="workbench-live-pill"
            data-active={
              statusFilter === "active" || statusFilter === "needs_human"
                ? "true"
                : undefined
            }
            onClick={handleLivePillClick}
            title="点击筛选进行中的对话"
          >
            <span className={s.livePillDot} aria-hidden="true" />
            <span>{livePillText}</span>
          </button>
        ) : (
          <span className={s.paneFooterHint}>
            {totalSessionCount > 0 ? `共 ${totalSessionCount} 个对话` : "工作台就绪"}
          </span>
        )}
      </div>
    </div>
  );
}
