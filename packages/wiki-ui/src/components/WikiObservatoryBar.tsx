/// <reference path="../styles.d.ts" />
/**
 * Serene Observatory topbar & compact Diagnostics Popover.
 * Keeps technical status (maintenance model, pending intake, atlas sessions)
 * tucked cleanly inside the popover instead of cluttering the primary canvas.
 */

import { useEffect, useRef, useState } from "react";

import type { WikiJourneyDto, WikiStatusDto } from "../notes";
import type { WikiWorkspaceView } from "./WikiWorkspacePanel";

export interface WikiObservatoryBarProps {
  readonly title: string;
  readonly view: WikiWorkspaceView;
  readonly status: WikiStatusDto | null;
  readonly journey: WikiJourneyDto | null;
  readonly openClarifyCount: number;
  readonly loading: boolean;
  readonly maintaining: boolean;
  readonly privacyMasked: boolean;
  readonly privacyShortcutLabel: string;
  readonly canReplay: boolean;
  readonly maintenanceModelHref?: string | undefined;
  readonly onChangeView: (view: WikiWorkspaceView) => void;
  readonly onReplayGrowth: () => void;
  readonly onOpenPlaques: () => void;
  readonly onOpenPlate: () => void;
  readonly onTogglePrivacyMask: () => void;
  readonly onMaintainNow: () => void;
  readonly onRefresh: () => void;
  readonly onConfigureMaintenanceModel?: (() => void) | undefined;
  readonly onRollbackToBuiltin?: (() => void) | undefined;
}

function formatLastRunLabel(lastRunAt: number | null | undefined): string {
  if (!lastRunAt || !Number.isFinite(lastRunAt)) return "本地私密";
  const diffMin = Math.max(0, Math.floor((Date.now() - lastRunAt) / 60_000));
  if (diffMin < 1) return "本地私密 · 刚刚整理";
  if (diffMin < 60) return `本地私密 · ${diffMin} 分钟前整理`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `本地私密 · ${diffHr} 小时前整理`;
  return `本地私密 · ${Math.floor(diffHr / 24)} 天前整理`;
}

export function WikiObservatoryBar({
  title,
  view,
  status,
  journey,
  openClarifyCount,
  loading,
  maintaining,
  privacyMasked,
  privacyShortcutLabel,
  canReplay,
  maintenanceModelHref,
  onChangeView,
  onReplayGrowth,
  onOpenPlaques,
  onOpenPlate,
  onTogglePrivacyMask,
  onMaintainNow,
  onRefresh,
  onConfigureMaintenanceModel,
  onRollbackToBuiltin,
}: WikiObservatoryBarProps) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!popoverOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!popoverRef.current?.contains(e.target as Node)) {
        setPopoverOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPopoverOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [popoverOpen]);

  const companionDays = journey?.companionDays ?? 0;
  const maintainModelLabel = status?.maintenance.lastModel
    ? `${status.maintenance.lastProvider ? `${status.maintenance.lastProvider} · ` : ""}${status.maintenance.lastModel}`
    : "按辅助模型配置运行";
  const pendingIntake = status?.counts.pendingIntake ?? 0;
  const atlasSessions = journey?.atlasSessions ?? 0;

  return (
    <header className="wk-obs-bar" data-testid="wiki-observatory-bar">
      <div className="wk-obs-bar-left">
        <h2 className="wk-title">{title}</h2>
        <span className="wk-obs-sep" aria-hidden="true" />
        <span className="wk-obs-sub" data-testid="wiki-status-counts">
          {companionDays > 0
            ? `已陪伴 ${companionDays} 天 · 仅保存在本机`
            : status
              ? `${status.counts.pages} 主题 · ${status.counts.blocks} 条记录 · 仅保存在本机`
              : "仅保存在本机"}
        </span>
      </div>

      <div className="wk-header-tabs" role="tablist" aria-label="记忆星图视图">
        <button
          type="button"
          role="tab"
          className="wk-tab"
          aria-selected={view === "graph"}
          data-active={view === "graph" ? "true" : undefined}
          onClick={() => onChangeView("graph")}
        >
          星图
        </button>
        <button
          type="button"
          role="tab"
          className="wk-tab"
          aria-selected={view === "read"}
          data-active={view === "read" ? "true" : undefined}
          onClick={() => onChangeView("read")}
        >
          阅读
        </button>
        <button
          type="button"
          role="tab"
          className="wk-tab"
          data-tour="knowledge-conflict-tab"
          aria-selected={view === "clarify"}
          data-active={view === "clarify" ? "true" : undefined}
          onClick={() => onChangeView("clarify")}
        >
          等你决定{openClarifyCount > 0 ? ` (${openClarifyCount})` : ""}
        </button>
      </div>

      <div className="wk-obs-bar-right" ref={popoverRef}>
        <button
          type="button"
          className="wk-status-pill"
          data-testid="wiki-diagnostics-trigger"
          aria-expanded={popoverOpen}
          title="查看本机存储与后台整理状态"
          onClick={() => setPopoverOpen((prev) => !prev)}
        >
          <span className="wk-pulse-dot" aria-hidden="true" />
          <span>{formatLastRunLabel(status?.maintenance.lastRunAt)}</span>
        </button>

        {canReplay ? (
          <button
            type="button"
            className="wk-btn wk-btn--xs"
            data-testid="wiki-replay-btn"
            onClick={onReplayGrowth}
          >
            重播成长
          </button>
        ) : null}

        <button
          type="button"
          className="wk-btn wk-btn--xs"
          data-testid="wiki-plaques-btn"
          onClick={onOpenPlaques}
        >
          记忆年鉴
        </button>

        <button
          type="button"
          className="wk-btn wk-btn--xs wk-btn--primary"
          data-testid="wiki-plate-btn"
          title="生成星图名片"
          onClick={onOpenPlate}
        >
          星图名片
        </button>

        <button
          type="button"
          className="wk-btn wk-btn--xs"
          data-testid="wiki-privacy-mask-btn"
          data-active={privacyMasked ? "true" : undefined}
          aria-pressed={privacyMasked}
          title={`隐藏敏感信息（${privacyShortcutLabel}）`}
          onClick={onTogglePrivacyMask}
        >
          {privacyMasked ? "已遮罩" : "隐私遮罩"}
        </button>

        {popoverOpen ? (
          <div
            className="wk-diagnostics-popover"
            data-testid="wiki-diagnostics-popover"
            role="region"
            aria-label="本地记忆存储与整理状态"
          >
            <div className="wk-diag-head">
              <strong>本地记忆与后台整理</strong>
              <span className="wk-pill wk-pill--ok">仅存本机</span>
            </div>

            <div className="wk-diag-rows">
              <div className="wk-diag-row">
                <span>记忆规模</span>
                <span className="wk-diag-val">
                  {status ? `${status.counts.pages} 主题 · ${status.counts.blocks} 记录 · ${status.counts.aliases} 别名` : "—"}
                </span>
              </div>
              <div className="wk-diag-row">
                <span>后台整理模型</span>
                <span className="wk-diag-val">{maintainModelLabel}</span>
              </div>
              <div className="wk-diag-row">
                <span>待整理队列</span>
                <span className="wk-diag-val">{pendingIntake} 条</span>
              </div>
              <div className="wk-diag-row">
                <span>目录自动带入</span>
                <span className="wk-diag-val">{atlasSessions} 次对话</span>
              </div>
            </div>

            <div className="wk-diag-sep" />

            <div className="wk-diag-actions">
              <button
                type="button"
                className="wk-btn wk-btn--xs wk-btn--primary"
                data-testid="wiki-maintain-now-btn"
                disabled={maintaining || loading}
                onClick={() => {
                  setPopoverOpen(false);
                  onMaintainNow();
                }}
              >
                {maintaining ? "整理中…" : "立即整理"}
              </button>

              {onConfigureMaintenanceModel ? (
                <button
                  type="button"
                  className="wk-btn wk-btn--xs"
                  data-testid="wiki-maintain-model-link"
                  onClick={() => {
                    setPopoverOpen(false);
                    onConfigureMaintenanceModel();
                  }}
                >
                  整理模型
                </button>
              ) : maintenanceModelHref ? (
                <a
                  className="wk-btn wk-btn--xs"
                  data-testid="wiki-maintain-model-link"
                  href={maintenanceModelHref}
                >
                  整理模型
                </a>
              ) : null}

              <button
                type="button"
                className="wk-btn wk-btn--xs"
                data-testid="wiki-refresh-btn"
                onClick={() => {
                  setPopoverOpen(false);
                  onRefresh();
                }}
              >
                {loading ? "刷新中…" : "刷新"}
              </button>
            </div>

            {onRollbackToBuiltin ? (
              <div className="wk-diag-footer">
                <button
                  type="button"
                  className="wk-link-btn"
                  data-testid="wiki-rollback-builtin-btn"
                  onClick={() => {
                    setPopoverOpen(false);
                    onRollbackToBuiltin();
                  }}
                >
                  切回内置记忆（原文件完整保留）
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </header>
  );
}
