import {
  AiSkillsIcon,
  CtrlChevronDownIcon,
  CtrlChevronRightIcon,
  CtrlCloseIcon,
  CtrlPlusIcon,
  SysWarnIcon,
} from "@hermes/icons";
import s from "./uncategorized-divider.module.css";

export interface UncategorizedDividerProps {
  collapsed: boolean;
  count: number;
  alertCount?: number;
  hasErrorAlert?: boolean;
  isAnalyzing: boolean;
  canOrganize: boolean;
  isDropTarget?: boolean;
  hasCustomOrder?: boolean;
  onToggleCollapsed: () => void;
  onTriggerOrganize: () => void;
  onCancelOrganize: () => void;
  onNewChat: () => void;
  onResetOrder?: () => void;
}

export function UncategorizedDivider({
  collapsed,
  count,
  alertCount = 0,
  hasErrorAlert = false,
  isAnalyzing,
  canOrganize,
  isDropTarget = false,
  hasCustomOrder = false,
  onToggleCollapsed,
  onTriggerOrganize,
  onCancelOrganize,
  onNewChat,
  onResetOrder,
}: UncategorizedDividerProps) {
  const organizeLabel = isAnalyzing ? "取消整理" : "一键整理";
  const collapseLabel = collapsed ? "展开未归类对话" : "折叠未归类对话";

  return (
    <div
      className={s.root}
      data-testid="uncategorized-divider"
      data-collapsed={collapsed ? "true" : "false"}
      data-drop-over={isDropTarget ? "true" : undefined}
    >
      <button
        type="button"
        className={s.toggleArea}
        data-testid="uncategorized-divider-toggle"
        aria-expanded={!collapsed}
        aria-label={collapsed ? `未归类 ${count}，点击展开` : "折叠未归类对话"}
        onClick={onToggleCollapsed}
      >
        {isDropTarget ? (
          <span className={s.dropBadge} data-testid="recent-drop-badge">
            移出文件夹
          </span>
        ) : collapsed ? (
          <>
            <span className={s.capsuleLabel}>未归类</span>
            {alertCount > 0 ? (
              <span
                className={s.alertBadge}
                data-tone={hasErrorAlert ? "error" : "warning"}
                data-testid="uncategorized-alert-badge"
                aria-hidden="true"
              >
                <SysWarnIcon size={12} />
              </span>
            ) : null}
            <span className={s.capsuleCount} data-testid="uncategorized-count">
              {count}
            </span>
          </>
        ) : (
          <span className={s.hairline} aria-hidden="true" />
        )}
      </button>

      <div
        className={s.actions}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        {!collapsed && hasCustomOrder && onResetOrder ? (
          <button
            type="button"
            className={s.sortResetBtn}
            onClick={onResetOrder}
          >
            按时间排序
          </button>
        ) : null}

        <span className={s.iconBtnWrap}>
          <button
            type="button"
            className={s.organizeBtn}
            data-testid="uncategorized-organize-btn"
            data-analyzing={isAnalyzing ? "true" : undefined}
            aria-label={organizeLabel}
            aria-busy={isAnalyzing || undefined}
            disabled={!isAnalyzing && !canOrganize}
            onClick={isAnalyzing ? onCancelOrganize : onTriggerOrganize}
          >
            {isAnalyzing ? (
              <>
                <span className={s.spinnerRing} aria-hidden="true" />
                <CtrlCloseIcon size={12} aria-hidden="true" />
              </>
            ) : (
              <AiSkillsIcon size={12} aria-hidden="true" />
            )}
            <span className={s.organizeBtnText}>{isAnalyzing ? "取消" : "整理"}</span>
          </button>
          <span className={s.tooltip} role="tooltip">
            {organizeLabel}
          </span>
        </span>

        <span className={s.iconBtnWrap}>
          <button
            type="button"
            className={s.iconBtn}
            data-testid="uncategorized-new-chat-btn"
            aria-label="在未归类新建对话"
            title="新建对话"
            onClick={onNewChat}
          >
            <CtrlPlusIcon size={12} aria-hidden="true" />
          </button>
        </span>

        <button
          type="button"
          className={s.iconBtn}
          data-testid="uncategorized-chevron-btn"
          aria-label={collapseLabel}
          aria-expanded={!collapsed}
          title={collapseLabel}
          onClick={onToggleCollapsed}
        >
          {collapsed ? (
            <CtrlChevronRightIcon size={12} aria-hidden="true" />
          ) : (
            <CtrlChevronDownIcon size={12} aria-hidden="true" />
          )}
        </button>
      </div>
    </div>
  );
}
