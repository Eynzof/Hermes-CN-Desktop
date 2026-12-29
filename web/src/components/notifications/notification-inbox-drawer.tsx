import { useEffect, useRef, useState } from "react";
import { useSetAtom } from "jotai";
import { useNavigate } from "react-router-dom";
import {
  ChatMuteIcon,
  CtrlArrowRightIcon,
  CtrlCheckIcon,
  CtrlChevronDownIcon,
  CtrlChevronRightIcon,
  CtrlCloseIcon,
  ImRefreshIcon,
  NavExternalIcon,
  SysClockIcon,
  UiEyeOffIcon,
  UiSettingsIcon,
} from "@hermes/icons";
import {
  ANNOUNCEMENT_CATEGORY_LABELS,
  type OfficialAnnouncement,
} from "@/lib/announcements-feed";
import { splitInlineCodeSegments } from "@/lib/changelog-feed";
import { openExternalUrl } from "@/lib/external-links";
import {
  DND_PRESET_OPTIONS,
  redactNotificationCopy,
  useNotificationControls,
} from "@/lib/notification-dnd";
import { openPendingMemoryDialogAtom } from "@/stores/pending-memory";
import { activeSessionIdAtom } from "@/stores/ui";
import type {
  RecentInboxItem,
  UpdateBriefCard,
  UrgentInboxItem,
} from "@/hooks/use-notifications-inbox";
import type { NotificationInboxTab } from "./notifications-inbox-state";
import s from "./notification-inbox-drawer.module.css";

export interface NotificationInboxDrawerProps {
  open: boolean;
  activeTab: NotificationInboxTab;
  onTabChange: (tab: NotificationInboxTab) => void;
  onClose: () => void;
  urgentItems: readonly UrgentInboxItem[];
  recentItems: readonly RecentInboxItem[];
  unreadAnnouncements: readonly OfficialAnnouncement[];
  readAnnouncements: readonly OfficialAnnouncement[];
  updateBrief: UpdateBriefCard | null;
  refreshingAnnouncements: boolean;
  onMarkRecentRead: (item: RecentInboxItem) => void;
  onMarkAllRecentRead: () => void;
  onMarkAnnouncementRead: (item: OfficialAnnouncement) => void;
  onMarkAllAnnouncementsRead: () => void;
  onRefreshAnnouncements: () => void;
}

function formatRelativeTime(timestampMs: number): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (diffSec < 60) return "刚刚";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours} 小时前`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return "昨天";
  return `${diffDays} 天前`;
}

function formatIsoDate(iso: string): string {
  const match = iso.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : iso;
}

function InlineCodeLine({ text }: { text: string }) {
  const segments = splitInlineCodeSegments(text);
  return (
    <>
      {segments.map((seg, idx) =>
        seg.code ? (
          <code key={idx} className={s.inlineCode}>
            {seg.text}
          </code>
        ) : (
          <span key={idx}>{seg.text}</span>
        ),
      )}
    </>
  );
}

export function NotificationInboxDrawer({
  open,
  activeTab,
  onTabChange,
  onClose,
  urgentItems,
  recentItems,
  unreadAnnouncements,
  readAnnouncements,
  updateBrief,
  refreshingAnnouncements,
  onMarkRecentRead,
  onMarkAllRecentRead,
  onMarkAnnouncementRead,
  onMarkAllAnnouncementsRead,
  onRefreshAnnouncements,
}: NotificationInboxDrawerProps) {
  const navigate = useNavigate();
  const setActiveSessionId = useSetAtom(activeSessionIdAtom);
  const openPendingMemoryDialog = useSetAtom(openPendingMemoryDialogAtom);
  const controls = useNotificationControls();

  const [dndPickerOpen, setDndPickerOpen] = useState(false);
  const [recentCollapsed, setRecentCollapsed] = useState(false);
  const [readAnnouncementsExpanded, setReadAnnouncementsExpanded] = useState(false);
  const drawerRef = useRef<HTMLElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (open) {
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      drawerRef.current?.focus({ preventScroll: true });
      return;
    }
    const prev = previousFocusRef.current;
    if (prev && prev.isConnected) {
      prev.focus({ preventScroll: true });
    }
    previousFocusRef.current = null;
  }, [open]);

  if (!open) return null;

  const inboxCount = urgentItems.length + recentItems.length;
  const announcementsCount = unreadAnnouncements.length + (updateBrief ? 1 : 0);

  const handleOpenUrgentItem = (item: UrgentInboxItem) => {
    if (item.openMemoryDialog) {
      openPendingMemoryDialog(item.profile ?? null);
      onClose();
      return;
    }
    if (item.sessionId) {
      setActiveSessionId(item.sessionId);
    }
    if (item.route) {
      navigate(item.route);
    }
    onClose();
  };

  const handleOpenRecentItem = (item: RecentInboxItem) => {
    onMarkRecentRead(item);
    if (item.sessionId) {
      setActiveSessionId(item.sessionId);
    }
    navigate(item.route);
    onClose();
  };

  const handleAnnouncementAction = (item: OfficialAnnouncement) => {
    if (!item.action) return;
    onMarkAnnouncementRead(item);
    if (item.action.type === "route") {
      navigate(item.action.target);
      onClose();
    } else {
      void openExternalUrl(item.action.target);
    }
  };

  return (
    <div
      className={s.backdrop}
      data-testid="notification-inbox-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside
        ref={drawerRef}
        tabIndex={-1}
        className={s.drawer}
        role="dialog"
        aria-modal="true"
        aria-label="通知中心"
        data-testid="notification-inbox-drawer"
        data-no-drag
      >
        <header className={s.header}>
          <div className={s.headerTitleGroup}>
            <h2 className={s.headerTitle}>通知中心</h2>
          </div>

          <div className={s.headerActions}>
            <button
              type="button"
              className={s.headerIconBtn}
              data-active={controls.dndActive || dndPickerOpen ? "true" : undefined}
              data-testid="drawer-dnd-toggle"
              aria-label="临时免打扰"
              title="临时免打扰"
              onClick={() => setDndPickerOpen((prev) => !prev)}
            >
              <ChatMuteIcon size={16} aria-hidden="true" />
            </button>

            <button
              type="button"
              className={s.headerIconBtn}
              data-testid="drawer-open-settings"
              aria-label="通知设置"
              title="通知设置"
              onClick={() => {
                navigate("/notifications");
                onClose();
              }}
            >
              <UiSettingsIcon size={16} aria-hidden="true" />
            </button>

            <button
              type="button"
              className={s.headerIconBtn}
              data-testid="drawer-close"
              aria-label="关闭通知中心"
              title="关闭 (Esc)"
              onClick={onClose}
            >
              <CtrlCloseIcon size={16} aria-hidden="true" />
            </button>
          </div>
        </header>

        {(controls.dndActive || controls.privacyMode) && (
          <div className={s.statusStrip}>
            {controls.dndActive && (
              <span className={s.dndPill} data-testid="drawer-dnd-badge">
                <SysClockIcon size={12} aria-hidden="true" />
                <span>{controls.dndCountdownLabel}</span>
                <button
                  type="button"
                  className={s.dndClearBtn}
                  data-testid="drawer-dnd-clear"
                  onClick={() => controls.clearDnd()}
                >
                  立即解除
                </button>
              </span>
            )}
            {controls.privacyMode && (
              <span className={s.privacyPill} data-testid="drawer-privacy-badge">
                <UiEyeOffIcon size={12} aria-hidden="true" />
                <span>投屏脱敏中</span>
              </span>
            )}
          </div>
        )}

        {dndPickerOpen && (
          <div className={s.dndQuickBar} data-testid="drawer-dnd-picker">
            <span className={s.dndQuickLabel}>暂停提醒：</span>
            {DND_PRESET_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={s.dndQuickBtn}
                onClick={() => {
                  controls.setDndPreset(option.value);
                  setDndPickerOpen(false);
                }}
              >
                {option.label}
              </button>
            ))}
            {controls.dndActive && (
              <button
                type="button"
                className={s.dndQuickBtn}
                onClick={() => {
                  controls.clearDnd();
                  setDndPickerOpen(false);
                }}
              >
                立即解除
              </button>
            )}
          </div>
        )}

        <div className={s.tabs} role="tablist" aria-label="通知分类">
          <button
            type="button"
            role="tab"
            id="notif-tab-inbox"
            aria-selected={activeTab === "inbox"}
            className={s.tabBtn}
            data-testid="inbox-tab-pending"
            onClick={() => onTabChange("inbox")}
          >
            <span>待处理</span>
            {inboxCount > 0 && (
              <span className={s.tabCount} data-urgent={urgentItems.length > 0 ? "true" : undefined}>
                {inboxCount > 99 ? "99+" : inboxCount}
              </span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            id="notif-tab-announcements"
            aria-selected={activeTab === "announcements"}
            className={s.tabBtn}
            data-testid="inbox-tab-announcements"
            onClick={() => onTabChange("announcements")}
          >
            <span>系统公告</span>
            {announcementsCount > 0 && (
              <span
                className={s.tabCount}
                data-urgent={
                  unreadAnnouncements.some((a) => a.severity === "critical" || a.severity === "warning")
                    ? "true"
                    : undefined
                }
              >
                {announcementsCount > 99 ? "99+" : announcementsCount}
              </span>
            )}
          </button>
        </div>

        <div className={s.body}>
          {activeTab === "inbox" ? (
            <>
              {urgentItems.length > 0 && (
                <section className={s.section} data-testid="inbox-urgent-section">
                  <div className={s.sectionHeader}>
                    <span className={s.sectionTitleStatic}>
                      需要立即处理 · {urgentItems.length}
                    </span>
                    <span className={s.sectionHint}>不会被「全部已读」清除</span>
                  </div>

                  <div className={s.list}>
                    {urgentItems.map((item) => {
                      const copy = redactNotificationCopy(
                        { kind: item.kind, title: item.title, body: item.detail },
                        controls.privacyMode,
                      );
                      const tagTone =
                        item.kind === "approval" || item.kind === "secret" ? "danger" : "warn";
                      return (
                        <button
                          key={item.id}
                          type="button"
                          className={s.urgentCard}
                          data-kind={item.kind}
                          onClick={() => handleOpenUrgentItem(item)}
                        >
                          <div className={s.cardTop}>
                            <span className={s.tag} data-tone={tagTone}>
                              {item.tag}
                            </span>
                            <span className={s.cardTitle}>{copy.title}</span>
                            <span className={s.cardTime}>{formatRelativeTime(item.timestamp)}</span>
                          </div>
                          <p className={s.cardDetail}>{copy.body}</p>
                          <div className={s.cardFooter}>
                            {item.profile && !controls.privacyMode && (
                              <span className={s.profileTag}>{item.profile}</span>
                            )}
                            <span className={s.ctaInline}>
                              <span>{item.ctaLabel}</span>
                              <CtrlArrowRightIcon size={12} aria-hidden="true" />
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}

              <section className={s.section} data-testid="inbox-recent-section">
                <div className={s.sectionHeader}>
                  <button
                    type="button"
                    className={s.sectionTitleBtn}
                    onClick={() => setRecentCollapsed((prev) => !prev)}
                  >
                    {recentCollapsed ? (
                      <CtrlChevronRightIcon size={12} aria-hidden="true" />
                    ) : (
                      <CtrlChevronDownIcon size={12} aria-hidden="true" />
                    )}
                    <span>最近动态 · {recentItems.length}</span>
                  </button>

                  <button
                    type="button"
                    className={s.linkBtn}
                    data-testid="inbox-mark-all-recent-read"
                    disabled={recentItems.length === 0}
                    onClick={onMarkAllRecentRead}
                  >
                    <CtrlCheckIcon size={12} aria-hidden="true" />
                    <span>全部已读</span>
                  </button>
                </div>

                {!recentCollapsed && recentItems.length > 0 && (
                  <div className={s.list}>
                    {recentItems.map((item) => {
                      const copyKind =
                        item.kind === "error"
                          ? "error"
                          : item.kind === "cron"
                            ? "cron"
                            : "complete";
                      const copy = redactNotificationCopy(
                        { kind: copyKind, title: item.title, body: item.detail },
                        controls.privacyMode,
                      );
                      return (
                        <div
                          key={item.id}
                          role="button"
                          tabIndex={0}
                          className={s.recentCard}
                          onClick={() => handleOpenRecentItem(item)}
                          onKeyDown={(event) => {
                            if (event.target !== event.currentTarget) return;
                            if (event.key === "Enter" || event.key === " ") {
                              event.preventDefault();
                              handleOpenRecentItem(item);
                            }
                          }}
                        >
                          <div className={s.cardTop}>
                            <span
                              className={s.tag}
                              data-tone={item.kind === "error" ? "danger" : "info"}
                            >
                              {item.tag}
                            </span>
                            <span className={s.cardTitle}>{copy.title}</span>
                            <span className={s.cardTime}>{formatRelativeTime(item.timestamp)}</span>
                          </div>
                          <p className={s.cardDetail}>{copy.body}</p>
                          <div className={s.cardFooter}>
                            {item.profile && !controls.privacyMode && (
                              <span className={s.profileTag}>{item.profile}</span>
                            )}
                            <button
                              type="button"
                              className={s.readActionBtn}
                              onClick={(event) => {
                                event.stopPropagation();
                                onMarkRecentRead(item);
                              }}
                            >
                              <CtrlCheckIcon size={12} aria-hidden="true" />
                              <span>{item.kind === "error" ? "忽略" : "已读"}</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {urgentItems.length === 0 && recentItems.length === 0 && (
                  <div className={s.emptyState}>
                    全部处理完毕，当前没有待处理事项或未读动态。
                  </div>
                )}
              </section>
            </>
          ) : (
            <>
              <div className={s.sectionHeader}>
                <span className={s.sectionTitleStatic}>官方通知与版本简报</span>
                <div className={s.headerActions}>
                  <button
                    type="button"
                    className={s.linkBtn}
                    data-testid="announcements-refresh-btn"
                    disabled={refreshingAnnouncements}
                    onClick={onRefreshAnnouncements}
                  >
                    <ImRefreshIcon size={12} aria-hidden="true" />
                    <span>{refreshingAnnouncements ? "刷新中" : "刷新"}</span>
                  </button>
                  <button
                    type="button"
                    className={s.linkBtn}
                    data-testid="announcements-mark-all-read"
                    disabled={unreadAnnouncements.length === 0}
                    onClick={onMarkAllAnnouncementsRead}
                  >
                    <CtrlCheckIcon size={12} aria-hidden="true" />
                    <span>全部已读</span>
                  </button>
                </div>
              </div>

              {updateBrief && (
                <section className={s.updateCard} data-testid="inbox-update-brief-card">
                  <div className={s.cardTop}>
                    <span className={s.tag} data-tone="info">
                      软件更新
                    </span>
                    <span className={s.cardTitle}>{updateBrief.label}</span>
                  </div>
                  <div className={s.updateMeta}>
                    当前 v{updateBrief.currentVersion}
                    {updateBrief.targetVersion ? ` → 最新 v${updateBrief.targetVersion}` : ""}
                  </div>
                  {updateBrief.highlights.length > 0 && (
                    <ul className={s.highlights}>
                      {updateBrief.highlights.map((line, index) => (
                        <li key={index}>
                          <InlineCodeLine text={line} />
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className={s.announcementActions}>
                    <button
                      type="button"
                      className={s.primaryActionBtn}
                      onClick={() => {
                        navigate(updateBrief.route);
                        onClose();
                      }}
                    >
                      <span>查看更新页</span>
                      <CtrlArrowRightIcon size={12} aria-hidden="true" />
                    </button>
                  </div>
                </section>
              )}

              {unreadAnnouncements.length > 0 ? (
                <div className={s.list} data-testid="announcements-unread-list">
                  {unreadAnnouncements.map((item) => (
                    <article
                      key={item.id}
                      className={s.announcementCard}
                      data-severity={item.severity}
                    >
                      <div className={s.cardTop}>
                        <span
                          className={s.tag}
                          data-tone={
                            item.severity === "critical"
                              ? "danger"
                              : item.severity === "warning"
                                ? "warn"
                                : "info"
                          }
                        >
                          {ANNOUNCEMENT_CATEGORY_LABELS[item.category]}
                        </span>
                        <span className={s.cardTitle}>{item.title}</span>
                        <span className={s.cardTime}>{formatIsoDate(item.publishedAt)}</span>
                      </div>
                      <p className={s.cardDetail}>{item.summary}</p>
                      {item.highlights && item.highlights.length > 0 && (
                        <ul className={s.highlights}>
                          {item.highlights.map((line, index) => (
                            <li key={index}>
                              <InlineCodeLine text={line} />
                            </li>
                          ))}
                        </ul>
                      )}
                      <div className={s.announcementActions}>
                        {item.action ? (
                          <button
                            type="button"
                            className={s.primaryActionBtn}
                            onClick={() => handleAnnouncementAction(item)}
                          >
                            <span>{item.action.label}</span>
                            {item.action.type === "external" ? (
                              <NavExternalIcon size={12} aria-hidden="true" />
                            ) : (
                              <CtrlArrowRightIcon size={12} aria-hidden="true" />
                            )}
                          </button>
                        ) : (
                          <span />
                        )}
                        <button
                          type="button"
                          className={s.readActionBtn}
                          onClick={() => onMarkAnnouncementRead(item)}
                        >
                          <CtrlCheckIcon size={12} aria-hidden="true" />
                          <span>标记已读</span>
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                !updateBrief && (
                  <div className={s.emptyState}>
                    暂无新的官方公告。我们只会在有紧急修复或重要版本简报时推送通知。
                  </div>
                )
              )}

              {readAnnouncements.length > 0 && (
                <section className={s.section}>
                  <button
                    type="button"
                    className={s.sectionTitleBtn}
                    onClick={() => setReadAnnouncementsExpanded((prev) => !prev)}
                  >
                    {readAnnouncementsExpanded ? (
                      <CtrlChevronDownIcon size={12} aria-hidden="true" />
                    ) : (
                      <CtrlChevronRightIcon size={12} aria-hidden="true" />
                    )}
                    <span>已读公告 ({readAnnouncements.length})</span>
                  </button>

                  {readAnnouncementsExpanded && (
                    <div className={s.list}>
                      {readAnnouncements.map((item) => (
                        <article
                          key={item.id}
                          className={s.announcementCard}
                          data-severity={item.severity}
                          data-read="true"
                        >
                          <div className={s.cardTop}>
                            <span className={s.tag}>
                              {ANNOUNCEMENT_CATEGORY_LABELS[item.category]}
                            </span>
                            <span className={s.cardTitle}>{item.title}</span>
                            <span className={s.cardTime}>{formatIsoDate(item.publishedAt)}</span>
                          </div>
                          <p className={s.cardDetail}>{item.summary}</p>
                          {item.highlights && item.highlights.length > 0 && (
                            <ul className={s.highlights}>
                              {item.highlights.map((line, index) => (
                                <li key={index}>
                                  <InlineCodeLine text={line} />
                                </li>
                              ))}
                            </ul>
                          )}
                        </article>
                      ))}
                    </div>
                  )}
                </section>
              )}
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
