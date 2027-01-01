/// <reference path="../styles.d.ts" />
/**
 * HUD overlays for `WikiKnowledgeGraph`:
 * - Hover tooltip
 * - Whisper banner (Arrival Replay / Migration Awakening / Recall / Sovereignty)
 * - Top-left search & filter controls
 * - Day-1 "First Light" cold start card
 * - Unified Bottom Dock (honest stats, real `/v1/activity` timeline scrubber, zoom controls)
 */

import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";

import type { GraphNode } from "../notesGraph";
import { DAY1_STARTER_SEEDS, formatDateYmd } from "../observatory-helpers";
import type { HoveredNodeTip } from "./useWikiGraphCanvas";

export interface WikiWhisperState {
  readonly text: string;
  readonly tone: "ok" | "info" | "warn";
  readonly dismissAfterMs?: number;
  readonly ctaLabel?: string | undefined;
  readonly onCta?: (() => void) | undefined;
}

export interface WikiGraphHudProps {
  readonly drawerOpen: boolean;
  readonly privacyMasked: boolean;
  readonly hoverTip: HoveredNodeTip | null;
  readonly whisper: WikiWhisperState | null;
  readonly query: string;
  readonly searchOpen: boolean;
  readonly searchIdx: number;
  readonly dropdownList: readonly GraphNode[];
  readonly searchWrapRef: RefObject<HTMLDivElement | null>;
  readonly searchInputRef: RefObject<HTMLInputElement | null>;
  readonly filterMode: "all" | "pinned" | "clarify";
  readonly openClarifyTotal: number;
  readonly showMentions: boolean;
  readonly hideOrphans: boolean;
  readonly includeDaily: boolean;
  readonly isDay1ColdStart: boolean;
  readonly isEmptyFiltered: boolean;
  readonly canMigrate: boolean;
  readonly migrating: boolean;
  readonly visibleStats: {
    readonly nodes: number;
    readonly edges: number;
    readonly facts: number;
    readonly evos: number;
  };
  readonly timeBounds: { readonly min: number; readonly max: number } | null;
  readonly cutoffMs: number | null;
  readonly timelineProgress: number;
  readonly sparkBars: ReadonlyArray<{ readonly day: string; readonly ratio: number }>;
  readonly onDismissWhisper?: (() => void) | undefined;
  readonly onQueryChange: (next: string) => void;
  readonly onSearchFocus: () => void;
  readonly onSearchKeyDown: (e: ReactKeyboardEvent<HTMLInputElement>) => void;
  readonly onHoverSearchIdx: (idx: number) => void;
  readonly onPickSearchNode: (uid: string) => void;
  readonly onSelectFilterMode: (mode: "all" | "pinned" | "clarify") => void;
  readonly onToggleMentions: () => void;
  readonly onToggleOrphans: () => void;
  readonly onToggleDaily: () => void;
  readonly onStartChatWithPrompt?: ((prompt: string) => void | Promise<void>) | undefined;
  readonly onMigrateLegacy?: (() => void | Promise<void>) | undefined;
  readonly onTimelineProgressChange: (next: number) => void;
  readonly onZoomIn: () => void;
  readonly onZoomOut: () => void;
  readonly onFitView: () => void;
  readonly onRelayout: () => void;
  readonly playing?: boolean;
  readonly onPlayback?: () => void;
  readonly onShowcase?: () => void;
}

export function WikiGraphHud({
  drawerOpen,
  privacyMasked,
  hoverTip,
  whisper,
  query,
  searchOpen,
  searchIdx,
  dropdownList,
  searchWrapRef,
  searchInputRef,
  filterMode,
  openClarifyTotal,
  showMentions,
  hideOrphans,
  includeDaily,
  isDay1ColdStart,
  isEmptyFiltered,
  canMigrate,
  migrating,
  visibleStats,
  timeBounds,
  cutoffMs,
  timelineProgress,
  sparkBars,
  onDismissWhisper,
  onQueryChange,
  onSearchFocus,
  onSearchKeyDown,
  onHoverSearchIdx,
  onPickSearchNode,
  onSelectFilterMode,
  onToggleMentions,
  onToggleOrphans,
  onToggleDaily,
  onStartChatWithPrompt,
  onMigrateLegacy,
  onTimelineProgressChange,
  onZoomIn,
  onZoomOut,
  onFitView,
  onRelayout,
  playing,
  onPlayback,
  onShowcase,
}: WikiGraphHudProps) {
  return (
    <>
      {hoverTip && !drawerOpen ? (
        <div
          className={privacyMasked ? "wk-hover-tip wk-maskable" : "wk-hover-tip"}
          style={{
            left: `${Math.max(12, Math.min(hoverTip.x + 14, 720))}px`,
            top: `${Math.max(56, hoverTip.y - 44)}px`,
          }}
        >
          <div className="wk-hover-tip-title">
            {hoverTip.node.title}
          </div>
          <div className="wk-hover-tip-sub">
            记得 {hoverTip.node.activeBlockCount} 件事 · 改过 {hoverTip.node.supersededBlockCount} 次想法 · {hoverTip.node.degree} 条关联
          </div>
        </div>
      ) : null}

      {whisper ? (
        <div
          className={drawerOpen ? "wk-whisper-banner wk-whisper-banner--shifted" : "wk-whisper-banner"}
          data-testid="graph-whisper-banner"
          data-tone={whisper.tone}
          role="status"
        >
          <span className="wk-whisper-dot" data-tone={whisper.tone} aria-hidden="true" />
          <span className={privacyMasked ? "wk-maskable" : undefined} data-testid="graph-whisper-text">{whisper.text}</span>
          {whisper.ctaLabel && whisper.onCta ? (
            <button
              type="button"
              className="wk-whisper-btn wk-whisper-btn--accent"
              data-testid="graph-whisper-cta"
              onClick={whisper.onCta}
            >
              {whisper.ctaLabel}
            </button>
          ) : null}
          {onDismissWhisper ? (
            <button
              type="button"
              className="wk-whisper-btn"
              aria-label="关闭提示"
              onClick={onDismissWhisper}
            >
              ✕
            </button>
          ) : null}
        </div>
      ) : null}

      <div
        className={drawerOpen ? "wk-graph-toolbar wk-graph-toolbar--shifted" : "wk-graph-toolbar"}
        data-testid="graph-toolbar"
      >
        <div className="wk-graph-search-wrap" data-tour="knowledge-search" ref={searchWrapRef}>
          <input
            ref={searchInputRef}
            type="search"
            className={privacyMasked ? "wk-input wk-graph-search-input wk-maskable" : "wk-input wk-graph-search-input"}
            aria-label="搜索星图节点"
            data-testid="graph-node-search-input"
            placeholder="搜索主题、别名或记忆（按 /）…"
            value={query}
            onFocus={onSearchFocus}
            onChange={(event) => onQueryChange(event.target.value)}
            onKeyDown={onSearchKeyDown}
            autoComplete="off"
            spellCheck={false}
          />
          {searchOpen && query.trim() !== "" ? (
            <div
              className={privacyMasked ? "wk-graph-search-dropdown wk-maskable" : "wk-graph-search-dropdown"}
              role="listbox"
              data-testid="graph-node-search-dropdown"
            >
              {dropdownList.length === 0 ? (
                <div className="wk-graph-search-empty">未找到匹配星节点</div>
              ) : (
                dropdownList.map((n, idx) => (
                  <button
                    key={n.uid}
                    type="button"
                    role="option"
                    aria-selected={idx === searchIdx}
                    data-testid={`graph-search-option-${n.uid}`}
                    data-active={idx === searchIdx ? "true" : undefined}
                    className="wk-graph-search-option"
                    onMouseEnter={() => onHoverSearchIdx(idx)}
                    onClick={() => onPickSearchNode(n.uid)}
                  >
                    <span className={privacyMasked ? "wk-maskable" : undefined}>{n.title}</span>
                    <span className="wk-graph-search-option-deg">{n.degree} 关联</span>
                  </button>
                ))
              )}
            </div>
          ) : null}
        </div>

        <button
          type="button"
          className="wk-filter-pill"
          data-testid="graph-filter-all"
          data-active={filterMode === "all" ? "true" : undefined}
          onClick={() => onSelectFilterMode("all")}
        >
          全部星图
        </button>

        <button
          type="button"
          className="wk-filter-pill"
          data-testid="graph-filter-pinned"
          data-active={filterMode === "pinned" ? "true" : undefined}
          onClick={() => onSelectFilterMode("pinned")}
        >
          北极星规则
        </button>

        <button
          type="button"
          className="wk-filter-pill"
          data-testid="graph-filter-clarify"
          data-tone={openClarifyTotal > 0 ? "warn" : undefined}
          data-active={filterMode === "clarify" ? "true" : undefined}
          onClick={() => onSelectFilterMode("clarify")}
        >
          等你决定{openClarifyTotal > 0 ? ` (${openClarifyTotal})` : ""}
        </button>

        <button
          type="button"
          className="wk-filter-pill"
          data-testid="graph-toggle-mentions"
          data-active={showMentions ? "true" : undefined}
          onClick={onToggleMentions}
        >
          显示提及
        </button>

        <button
          type="button"
          className="wk-filter-pill"
          data-testid="graph-toggle-orphans"
          data-active={hideOrphans ? "true" : undefined}
          onClick={onToggleOrphans}
        >
          隐藏孤立页
        </button>

        <button
          type="button"
          className="wk-filter-pill"
          data-testid="graph-toggle-daily"
          data-active={includeDaily ? "true" : undefined}
          onClick={onToggleDaily}
        >
          显示日记页
        </button>
      </div>

      {isDay1ColdStart ? (
        <div className="wk-cold-start-card" data-testid="graph-cold-start-card">
          <h3 className="wk-cold-title">Hermes 还不认识你</h3>
          <p className="wk-cold-sub">
            聊几句，它会在这里点亮属于你的第一颗记忆星，所有记录只保存在这台电脑上。
          </p>
          <div className="wk-seed-grid">
            {DAY1_STARTER_SEEDS.map((seed) => (
              <button
                key={seed.id}
                type="button"
                className="wk-seed-btn"
                data-testid={`cold-seed-${seed.id}`}
                onClick={() => void onStartChatWithPrompt?.(seed.prompt)}
              >
                <span>{seed.label}</span>
                <span className="wk-muted-meta">{seed.badge} →</span>
              </button>
            ))}
          </div>
          {canMigrate && onMigrateLegacy ? (
            <div className="wk-cold-foot">
              <button
                type="button"
                className="wk-btn wk-btn--sm"
                data-testid="cold-migrate-legacy-btn"
                disabled={migrating}
                onClick={() => void onMigrateLegacy()}
              >
                {migrating ? "正在迁移旧版记忆…" : "从旧 MEMORY.md 一键无损迁移"}
              </button>
            </div>
          ) : null}
        </div>
      ) : isEmptyFiltered ? (
        <div className="wk-graph-empty" data-testid="graph-empty-state">
          <p className="wk-empty-title">当前筛选条件下暂无星节点</p>
          <p className="wk-empty-hint">可尝试切换为「全部星图」，或关闭「隐藏孤立页」。</p>
        </div>
      ) : null}

      <div className={drawerOpen ? "wk-bottom-dock wk-bottom-dock--shifted" : "wk-bottom-dock"}>
        <div className="wk-dock-glass wk-hud-stats" data-testid="graph-stats">
          <div className="wk-stat-line">
            <span>星节点 <strong>{visibleStats.nodes}</strong></span>
            <span>记得的事 <strong>{visibleStats.facts}</strong></span>
            <span>关联 <strong>{visibleStats.edges}</strong></span>
            <span>改过想法 <strong>{visibleStats.evos}</strong></span>
          </div>
          <div className="wk-legend-line">
            <span>○ 北极星</span>
            <span>● 等你决定</span>
            <span>— 双链</span>
            <span>┈ 提及</span>
          </div>
        </div>

        {timeBounds ? (
          <div className="wk-dock-glass wk-hud-timeline" data-testid="graph-timeline-dock">
            <div className="wk-tl-head">
              {onPlayback && (
                <button type="button" className="wk-btn wk-btn--xs" data-testid="galaxy-playback" onClick={onPlayback}>
                  {playing ? "暂停" : "播放"}
                </button>
              )}
              <span className="wk-tl-title">按记录时间回看</span>
              <span className="wk-tl-date">
                <span className="wk-tl-start">{formatDateYmd(timeBounds.min)} → </span>{formatDateYmd(cutoffMs ?? timeBounds.max)}
              </span>
            </div>
            {sparkBars.length > 0 ? (
              <div className="wk-spark-bars" aria-hidden="true">
                {sparkBars.map((bar, idx) => (
                  <span
                    key={bar.day}
                    className={
                      idx / Math.max(1, sparkBars.length - 1) <= timelineProgress / 100
                        ? "wk-spark-bar wk-spark-bar--past"
                        : "wk-spark-bar"
                    }
                    style={{ height: `${Math.max(4, Math.round(bar.ratio * 12))}px` }}
                  />
                ))}
              </div>
            ) : null}
            <input
              type="range"
              className="wk-tl-range"
              aria-label="记忆时间轴进度"
              min={0}
              step={0.1}
              max={100}
              value={timelineProgress}
              onChange={(e) => onTimelineProgressChange(Number(e.target.value))}
            />
          </div>
        ) : null}

        <div className="wk-dock-glass wk-graph-controls" role="group" aria-label="记忆星图画布控制">
          <button
            type="button"
            className="wk-btn wk-btn--xs"
            data-testid="graph-zoom-in"
            title="放大（+）"
            onClick={onZoomIn}
          >
            +
          </button>
          <button
            type="button"
            className="wk-btn wk-btn--xs"
            data-testid="graph-zoom-out"
            title="缩小（-）"
            onClick={onZoomOut}
          >
            −
          </button>
          <button
            type="button"
            className="wk-btn wk-btn--xs"
            data-testid="graph-fit-view"
            title="回到「我」的居中视角（F）"
            onClick={onFitView}
          >
            居中
          </button>
          {onShowcase && (
            <button type="button" className="wk-btn wk-btn--xs" data-testid="galaxy-showcase" onClick={onShowcase}>
              自动漫游
            </button>
          )}
          <button
            type="button"
            className="wk-btn wk-btn--xs"
            data-testid="graph-relayout"
            title="重新整理星位"
            onClick={onRelayout}
          >
            重整布局
          </button>
        </div>
      </div>
    </>
  );
}
