/// <reference path="../styles.d.ts" />
/**
 * Humanized Floating Glass Inspector Drawer for Memory Observatory v2.
 * - De-geeked KPIs (`记得的事` / `改过的想法` / `相关的事`)
 * - Live `[设为北极星]` toggle (`POST /v1/ops`)
 * - Restrained neutral「等你决定」card with `--h-warn` left rule + Sovereignty Ritual
 * - Dismissible「这一天」memory whisper
 * - Before -> Now vertical Evolution Thread + `回看来源对话` jump
 * - Authority Ledger footer (`你亲自决定过 N 次 · 改过 M 次想法`) + instant `撤回`
 */

import { useMemo, useState } from "react";

import {
  actorLabel,
  type ClarifyItemDto,
  type NoteBlockDto,
  type NotePageDto,
  type WikiChatContext,
  type WikiJourneyDto,
} from "../notes";
import type { GraphNode } from "../notesGraph";
import {
  buildEvolutionEntries,
  formatShortMonthDay,
  type OnThisDayMatch,
} from "../observatory-helpers";
import { NoteBlockContent, NoteBlockTree, type NoteRenderContext } from "./NoteBlockContent";

export interface WikiGraphDrawerProps {
  readonly graphName: string;
  readonly domainLabel?: string;
  readonly selectedNode: GraphNode | null;
  readonly selectedPage: NotePageDto;
  readonly selectedTopBlocks: readonly NoteBlockDto[];
  readonly selectedPageBlocks: readonly NoteBlockDto[];
  readonly selectedGovernance: string | null;
  readonly explicitNeighbors: readonly GraphNode[];
  readonly mentionNeighbors: readonly GraphNode[];
  readonly pageClarifyItems: readonly ClarifyItemDto[];
  readonly onThisDay: OnThisDayMatch | null;
  readonly journey: WikiJourneyDto | null;
  readonly canBack: boolean;
  readonly canForward: boolean;
  readonly canToggleNorthStar: boolean;
  readonly togglingNorthStar: boolean;
  readonly resolvingClarifyUid: string | null;
  readonly canUndo: boolean;
  readonly undoing: boolean;
  readonly justLocked: boolean;
  readonly privacyMasked: boolean;
  readonly renderCtx: NoteRenderContext;
  readonly onBack: () => void;
  readonly onForward: () => void;
  readonly onClose: () => void;
  readonly onSelectNeighbor: (uid: string) => void;
  readonly onOpenFullPage: (pageUid: string) => void;
  readonly onToggleNorthStar?: ((page: NotePageDto) => void | Promise<void>) | undefined;
  readonly onResolveClarify?: ((uid: string, answer: string, pageUid: string) => Promise<void>) | undefined;
  readonly onDismissOnThisDay?: (() => void) | undefined;
  readonly onUndoLast?: (() => void | Promise<void>) | undefined;
  readonly onOpenSession?: ((sessionId: string, messageId?: string | number) => void | Promise<void>) | undefined;
  readonly onStartChatWithContext?: ((context: WikiChatContext) => void | Promise<void>) | undefined;
}

export function WikiGraphDrawer({
  graphName,
  domainLabel,
  selectedNode,
  selectedPage,
  selectedTopBlocks,
  selectedPageBlocks,
  selectedGovernance,
  explicitNeighbors,
  mentionNeighbors,
  pageClarifyItems,
  onThisDay,
  journey,
  canBack,
  canForward,
  canToggleNorthStar,
  togglingNorthStar,
  resolvingClarifyUid,
  canUndo,
  undoing,
  justLocked,
  privacyMasked,
  renderCtx,
  onBack,
  onForward,
  onClose,
  onSelectNeighbor,
  onOpenFullPage,
  onToggleNorthStar,
  onResolveClarify,
  onDismissOnThisDay,
  onUndoLast,
  onOpenSession,
  onStartChatWithContext,
}: WikiGraphDrawerProps) {
  const [showAllNeighbors, setShowAllNeighbors] = useState(false);
  const [showRawTree, setShowRawTree] = useState(false);
  const [customDraftByUid, setCustomDraftByUid] = useState<Record<string, string>>({});
  const [clarifyLocalError, setClarifyLocalError] = useState<string | null>(null);

  const evolutionEntries = useMemo(
    () => buildEvolutionEntries(selectedPageBlocks),
    [selectedPageBlocks],
  );

  const totalNeighbors = explicitNeighbors.length + mentionNeighbors.length;
  const childPages = useMemo(
    () => [...renderCtx.indexed.pages.values()]
      .filter((p) => p.parentUid === selectedPage.uid && p.uid !== selectedPage.uid)
      .sort((a, b) => a.createdAt - b.createdAt || a.uid.localeCompare(b.uid)),
    [renderCtx.indexed.pages, selectedPage.uid],
  );
  const activeFacts = selectedNode?.activeBlockCount ?? evolutionEntries.length;
  const supersededCount =
    selectedNode?.supersededBlockCount ??
    selectedPageBlocks.filter((b) => b.props?.status === "superseded").length;
  const isPinned = Boolean(selectedPage.pinned);
  const maskClass = privacyMasked ? "wk-maskable" : "";

  const handleSubmitClarify = async (uid: string, answer: string) => {
    const clean = answer.trim();
    if (!clean || !onResolveClarify) return;
    setClarifyLocalError(null);
    try {
      await onResolveClarify(uid, clean, selectedPage.uid);
      setCustomDraftByUid((prev) => ({ ...prev, [uid]: "" }));
    } catch {
      setClarifyLocalError("提交决定失败，请稍后重试。");
    }
  };

  return (
    <aside
      className="wk-graph-drawer"
      data-testid="graph-page-drawer"
      aria-label="记忆星节点详情抽屉"
    >
      <div className="wk-graph-drawer-head">
        <div className="wk-graph-drawer-nav">
          <button
            type="button"
            className="wk-btn wk-btn--xs"
            data-testid="graph-drawer-back"
            disabled={!canBack}
            aria-label="上一个节点"
            onClick={onBack}
          >
            ←
          </button>
          <button
            type="button"
            className="wk-btn wk-btn--xs"
            data-testid="graph-drawer-forward"
            disabled={!canForward}
            aria-label="下一个节点"
            onClick={onForward}
          >
            →
          </button>
          <span className={privacyMasked ? "wk-drawer-crumb wk-maskable" : "wk-drawer-crumb"} data-testid="graph-drawer-crumb">
            {domainLabel ?? selectedNode?.sectorLabel ?? "个人记忆"} · {isPinned ? "常驻北极星" : "记忆主题"}
          </span>
        </div>

        <button
          type="button"
          className="wk-icon-btn"
          data-testid="graph-drawer-close"
          aria-label="关闭抽屉"
          onClick={onClose}
        >
          ✕
        </button>
      </div>

      <div className={`wk-graph-drawer-body ${maskClass}`}>
        <div className="wk-drawer-hero">
          <div className="wk-drawer-title-row">
            <h3 className="wk-graph-drawer-title">{selectedPage.title}</h3>
            {canToggleNorthStar && onToggleNorthStar ? (
              <button
                type="button"
                className="wk-northstar-btn"
                data-testid="drawer-toggle-northstar"
                data-pinned={isPinned ? "true" : undefined}
                disabled={togglingNorthStar}
                title="设为北极星后，每次新对话会自动带上这一页核心规则"
                onClick={() => void onToggleNorthStar(selectedPage)}
              >
                {isPinned ? "★ 常驻北极星" : "☆ 设为北极星"}
              </button>
            ) : null}
          </div>

          {selectedPage.summary ? (
            <p className="wk-drawer-summary">{selectedPage.summary}</p>
          ) : null}

          <div className="wk-alias-row">
            {selectedPage.aliases?.map((alias) => (
              <span key={alias} className="wk-pill">
                {alias}
              </span>
            ))}
            {isPinned ? (
              <span className="wk-pill wk-pill--info">
                每次新对话自动置顶生效
              </span>
            ) : null}
            {selectedPage.updatedAt > 0 ? (
              <span className="wk-pill">更新于 {formatShortMonthDay(selectedPage.updatedAt)}</span>
            ) : null}
          </div>

          {selectedGovernance ? (
            <div className="wk-notice-bar wk-note-gov-banner">{selectedGovernance}</div>
          ) : null}
        </div>

        {/* De-geeked 3-column KPI strip */}
        <div className="wk-kpi-strip" data-testid="drawer-kpi-strip">
          <div className="wk-kpi-box">
            <div className="wk-kpi-val">{activeFacts}</div>
            <div className="wk-kpi-lbl">记得的事</div>
          </div>
          <div className="wk-kpi-box">
            <div className="wk-kpi-val">{supersededCount}</div>
            <div className="wk-kpi-lbl">改过的想法</div>
          </div>
          <div className="wk-kpi-box">
            <div className="wk-kpi-val">{selectedNode?.degree ?? totalNeighbors}</div>
            <div className="wk-kpi-lbl">相关的事</div>
          </div>
        </div>

        {/* Restrained neutral "等你决定" sovereignty card */}
        {pageClarifyItems.map((item) => {
          const busy = resolvingClarifyUid === item.uid;
          const draft = customDraftByUid[item.uid] ?? "";
          return (
            <section
              key={item.uid}
              className="wk-sovereignty-card"
              data-testid={`drawer-clarify-${item.uid}`}
            >
              <div className="wk-sovereignty-top">
                <span>等你决定</span>
                <span className="wk-muted-meta">仅由你拍板</span>
              </div>
              <p className="wk-sovereignty-q">{item.question}</p>
              {item.evidence.length > 0 ? (
                <div className="wk-sovereignty-ev">{item.evidence[0]}</div>
              ) : null}
              {item.options.length > 0 ? (
                <div className="wk-sovereignty-opts">
                  {item.options.map((opt, idx) => (
                    <button
                      key={opt}
                      type="button"
                      className="wk-sovereignty-opt"
                      data-testid={`drawer-clarify-opt-${item.uid}-${idx}`}
                      disabled={busy}
                      onClick={() => void handleSubmitClarify(item.uid, opt)}
                    >
                      <span>{opt}</span>
                    </button>
                  ))}
                </div>
              ) : null}
              <div className="wk-clarify-form">
                <input
                  type="text"
                  className="wk-input"
                  aria-label="输入你的决定"
                  placeholder="或输入你的决定…"
                  value={draft}
                  disabled={busy}
                  onChange={(e) =>
                    setCustomDraftByUid((prev) => ({ ...prev, [item.uid]: e.target.value }))
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && draft.trim()) {
                      e.preventDefault();
                      void handleSubmitClarify(item.uid, draft);
                    }
                  }}
                />
                <button
                  type="button"
                  className="wk-btn wk-btn--xs wk-btn--primary"
                  disabled={busy || !draft.trim()}
                  onClick={() => void handleSubmitClarify(item.uid, draft)}
                >
                  {busy ? "保存中…" : "确认"}
                </button>
              </div>
              {clarifyLocalError ? (
                <div className="wk-inline-error" role="alert">
                  {clarifyLocalError}
                </div>
              ) : null}
            </section>
          );
        })}

        {/* Dismissible "这一天" memory whisper */}
        {onThisDay ? (
          <div className="wk-otd-card" data-testid="drawer-on-this-day">
            <div>
              <div className="wk-otd-tag">这一天 · {onThisDay.dateLabel}</div>
              <div className="wk-otd-text">{onThisDay.snippet}</div>
            </div>
            {onDismissOnThisDay ? (
              <button
                type="button"
                className="wk-icon-btn"
                data-testid="drawer-otd-dismiss"
                aria-label="关闭这一天回忆"
                onClick={onDismissOnThisDay}
              >
                ✕
              </button>
            ) : null}
          </div>
        ) : null}

        {/* Before -> Now vertical Evolution Thread */}
        <section className="wk-drawer-sec">
          <div className="wk-drawer-sec-head">
            <span>它记得什么 · 想法演进</span>
            {selectedTopBlocks.length > 0 ? (
              <button
                type="button"
                className="wk-link-btn"
                onClick={() => setShowRawTree((prev) => !prev)}
              >
                {showRawTree ? "查看演进视图" : "查看完整记录"}
              </button>
            ) : null}
          </div>

          {showRawTree ? (
            selectedTopBlocks.length === 0 ? (
              <p className="wk-empty-hint">该主题暂时没有内容记录。</p>
            ) : (
              <NoteBlockTree
                parentUid={selectedPage.uid}
                parentViewType={selectedPage.viewType}
                ctx={renderCtx}
              />
            )
          ) : evolutionEntries.length === 0 ? (
            <p className="wk-empty-hint">该主题暂时没有活跃记录。</p>
          ) : (
            <div className="wk-fact-list" data-testid="drawer-evolution-list">
              {evolutionEntries.map((entry, idx) => (
                <div
                  key={entry.id}
                  className={
                    justLocked && idx === 0
                      ? "wk-fact-item wk-fact-item--locked"
                      : "wk-fact-item"
                  }
                >
                  {entry.history.length > 0 ? (
                    <div className="wk-evo-thread">
                      {entry.history.map((oldBlk) => (
                        <div key={oldBlk.uid} className="wk-evo-old">
                          <s>{oldBlk.string}</s>
                        </div>
                      ))}
                      <div className="wk-evo-now">
                        <NoteBlockContent block={entry.current} ctx={renderCtx} />
                      </div>
                    </div>
                  ) : (
                    <div className="wk-fact-text">
                      <NoteBlockContent block={entry.current} ctx={renderCtx} />
                    </div>
                  )}

                  <div className="wk-fact-meta">
                    <span>
                      {entry.asOf || formatShortMonthDay(entry.current.updatedAt)}
                      {entry.current.editedBy || entry.current.createdBy
                        ? ` · ${actorLabel(entry.current.editedBy ?? entry.current.createdBy, renderCtx.userNames)}`
                        : ""}
                    </span>
                    {entry.sourceSessionId && onOpenSession ? (
                      <button
                        type="button"
                        className="wk-link-btn"
                        data-testid={`drawer-source-session-${entry.id}`}
                        onClick={() =>
                          void onOpenSession(
                            entry.sourceSessionId!,
                            entry.sourceMessageId ?? undefined,
                          )
                        }
                      >
                        回看来源对话 ↗
                      </button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {childPages.length > 0 ? (
          <section className="wk-drawer-sec" data-testid="graph-child-pages">
            <div className="wk-drawer-sec-head">子页面（{childPages.length}）</div>
            <div className="wk-graph-neighbor-chips">
              {childPages.map((child) => (
                <button
                  key={child.uid}
                  type="button"
                  className="wk-filter-pill"
                  onClick={() => onSelectNeighbor(child.uid)}
                >
                  {child.title}
                </button>
              ))}
            </div>
          </section>
        ) : null}

        {/* Related stars: explicit solid chips + dotted mention chips */}
        {totalNeighbors > 0 ? (
          <section className="wk-drawer-sec">
            <div className="wk-drawer-sec-head">
              <span>相关的事（{totalNeighbors}）</span>
              <span className="wk-muted-meta">实线双链 · 虚线提及</span>
            </div>
            <div className="wk-graph-neighbor-chips">
              {(showAllNeighbors
                ? explicitNeighbors
                : explicitNeighbors.slice(0, 8)
              ).map((nb) => (
                <button
                  key={nb.uid}
                  type="button"
                  className="wk-filter-pill"
                  data-testid={`graph-neighbor-${nb.uid}`}
                  onClick={() => {
                    setShowAllNeighbors(false);
                    onSelectNeighbor(nb.uid);
                  }}
                >
                  {nb.title}
                </button>
              ))}
              {(showAllNeighbors
                ? mentionNeighbors
                : mentionNeighbors.slice(0, Math.max(0, 8 - explicitNeighbors.length))
              ).map((nb) => (
                <button
                  key={`mention-${nb.uid}`}
                  type="button"
                  className="wk-filter-pill wk-filter-pill--mention"
                  data-testid={`graph-neighbor-${nb.uid}`}
                  onClick={() => {
                    setShowAllNeighbors(false);
                    onSelectNeighbor(nb.uid);
                  }}
                >
                  {nb.title}
                </button>
              ))}
              {!showAllNeighbors && totalNeighbors > 8 ? (
                <button
                  type="button"
                  className="wk-filter-pill"
                  onClick={() => setShowAllNeighbors(true)}
                >
                  +{totalNeighbors - 8}
                </button>
              ) : null}
            </div>
          </section>
        ) : null}
      </div>

      {/* Authority Ledger footer */}
      {(journey && (journey.humanDecisions > 0 || journey.humanOps > 0)) || canUndo ? (
        <div className="wk-authority-bar" data-testid="drawer-authority-bar">
          <span>
            你亲自决定过 <strong>{journey?.humanDecisions ?? 0}</strong> 次 · 改过{" "}
            <strong>{journey?.humanOps ?? 0}</strong> 次想法
          </span>
          {canUndo && onUndoLast ? (
            <button
              type="button"
              className="wk-link-btn"
              data-testid="drawer-undo-btn"
              disabled={undoing}
              onClick={() => void onUndoLast()}
            >
              {undoing ? "撤回中…" : "撤回"}
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="wk-drawer-foot">
        {onStartChatWithContext ? (
          <button
            type="button"
            className="wk-btn wk-btn--sm wk-btn--primary wk-drawer-primary-cta"
            data-testid="graph-drawer-start-chat"
            onClick={() =>
              void Promise.resolve(
                onStartChatWithContext({
                  pageUid: selectedPage.uid,
                  title: selectedPage.title,
                  subtitle: graphName,
                }),
              ).catch(() => {})
            }
          >
            带此记忆去对话
          </button>
        ) : null}
        <button
          type="button"
          className="wk-btn wk-btn--sm"
          data-testid="graph-drawer-open-full"
          onClick={() => onOpenFullPage(selectedPage.uid)}
        >
          打开整页
        </button>
      </div>
    </aside>
  );
}
