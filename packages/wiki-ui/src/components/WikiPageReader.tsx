/// <reference path="../styles.d.ts" />
/**
 * Reading view (`WikiPageTree` + article reader + collapsible backlinks)
 * extracted from `WikiWorkspacePanel` to keep each module focused and concise.
 */

import { useState } from "react";

import {
  actorLabel,
  type NoteBacklinkGroup,
  type NoteBlockDto,
  type NotePageDto,
  type UserNameMap,
  type WikiChatContext,
  type WikiSearchHitDto,
} from "../notes";
import { Collapsible, CollapsibleChevron } from "./Collapsible";
import { NoteBlockContent, NoteBlockTree, type NoteRenderContext } from "./NoteBlockContent";
import { WikiPageTree } from "./WikiPageTree";

export interface WikiPageReaderProps {
  readonly title: string;
  readonly pages: readonly NotePageDto[];
  readonly currentPage: NotePageDto | null;
  readonly topBlocks: readonly NoteBlockDto[];
  readonly freshnessBanner: string | null;
  readonly backlinks: readonly NoteBacklinkGroup[];
  readonly renderCtx: NoteRenderContext | null;
  readonly userNames?: UserNameMap | undefined;
  readonly loading: boolean;
  readonly loadFailed: boolean;
  readonly graphLoaded: boolean;
  readonly privacyMasked: boolean;
  readonly searchQuery: string;
  readonly searchHits: readonly WikiSearchHitDto[] | null;
  readonly searchLoading: boolean;
  readonly onSearchQueryChange: (q: string) => void;
  readonly onSelectPage: (pageUid: string) => void;
  readonly onRetryLoad: () => void;
  readonly onStartChatWithContext?: ((context: WikiChatContext) => void | Promise<void>) | undefined;
}

export function WikiPageReader({
  title,
  pages,
  currentPage,
  topBlocks,
  freshnessBanner,
  backlinks,
  renderCtx,
  userNames,
  loading,
  loadFailed,
  graphLoaded,
  privacyMasked,
  searchQuery,
  searchHits,
  searchLoading,
  onSearchQueryChange,
  onSelectPage,
  onRetryLoad,
  onStartChatWithContext,
}: WikiPageReaderProps) {
  const [backlinksOpen, setBacklinksOpen] = useState(true);

  return (
    <div className="wk-body">
      <WikiPageTree
        pages={pages}
        selectedPageUid={currentPage?.uid ?? null}
        searchQuery={searchQuery}
        searchHits={searchHits}
        searchLoading={searchLoading}
        privacyMasked={privacyMasked}
        onSearchQueryChange={onSearchQueryChange}
        onSelectPage={onSelectPage}
      />

      <main className={privacyMasked ? "wk-reader wk-maskable" : "wk-reader"}>
        {loading && !graphLoaded ? (
          <p className="wk-empty-hint">正在加载记忆内容…</p>
        ) : loadFailed && !graphLoaded ? (
          <div className="wk-empty-box" data-testid="wiki-error-state">
            <p className="wk-empty-title">记忆内容加载失败</p>
            <p className="wk-empty-hint">请确认个人记忆插件正常运行后点击重试。</p>
            <button
              type="button"
              className="wk-btn wk-btn--xs wk-retry-btn"
              data-testid="wiki-error-retry-btn"
              onClick={onRetryLoad}
            >
              重试
            </button>
          </div>
        ) : !currentPage || !renderCtx ? (
          <div className="wk-empty-box" data-testid="wiki-empty-state">
            <p className="wk-empty-title">这里还是空的</p>
            <p className="wk-empty-hint">开始对话或整理历史记录后，你的长期记忆页面会出现在这里。</p>
          </div>
        ) : (
          <article className="wk-page-article" data-testid="wiki-page-reader">
            <div className="wk-page-head">
              <div>
                <h1 className="wk-page-title">{currentPage.title}</h1>
                {currentPage.summary ? (
                  <p className="wk-page-summary">{currentPage.summary}</p>
                ) : null}
                <div className="wk-page-meta">
                  {currentPage.pinned ? <span className="wk-pill wk-pill--info">常驻北极星</span> : null}
                  {currentPage.aliases?.map((alias) => (
                    <span key={alias} className="wk-pill" data-testid={`wiki-alias-${alias}`}>
                      {alias}
                    </span>
                  ))}
                  {currentPage.createdBy ? (
                    <span className="wk-muted-meta">
                      维护来源：{actorLabel(currentPage.createdBy, userNames)}
                    </span>
                  ) : null}
                </div>
              </div>
              {onStartChatWithContext ? (
                <button
                  type="button"
                  className="wk-btn wk-btn--xs wk-btn--primary"
                  data-testid="wiki-start-chat-btn"
                  onClick={() =>
                    void Promise.resolve(
                      onStartChatWithContext({
                        pageUid: currentPage.uid,
                        title: currentPage.title,
                        subtitle: title,
                      }),
                    ).catch(() => {})
                  }
                >
                  带此记忆去对话
                </button>
              ) : null}
            </div>

            {freshnessBanner ? (
              <div
                className="wk-notice-bar wk-note-gov-banner"
                data-testid="wiki-freshness-banner"
                role="status"
              >
                {freshnessBanner}
              </div>
            ) : null}

            <div className="wk-page-blocks">
              {topBlocks.length === 0 ? (
                <p className="wk-empty-hint">该主题暂无内容记录。</p>
              ) : (
                <NoteBlockTree
                  parentUid={currentPage.uid}
                  parentViewType={currentPage.viewType}
                  ctx={renderCtx}
                />
              )}
            </div>

            <section className="wk-backlinks" data-testid="wiki-backlinks-section">
              <button
                type="button"
                className="wk-backlinks-toggle"
                aria-expanded={backlinksOpen}
                onClick={() => setBacklinksOpen((prev) => !prev)}
              >
                <CollapsibleChevron open={backlinksOpen} size={12} speed="fast" />
                <span>相关反向引用（{backlinks.length}）</span>
              </button>
              <Collapsible open={backlinksOpen} speed="fast">
                {backlinks.length === 0 ? (
                  <p className="wk-empty-hint">暂无其他主题引用当前页。</p>
                ) : (
                  <div className="wk-backlinks-list">
                    {backlinks.map((group) => (
                      <div key={group.sourcePage.uid} className="wk-backlink-group">
                        <button
                          type="button"
                          className="wk-link-btn wk-backlink-page"
                          onClick={() => onSelectPage(group.sourcePage.uid)}
                        >
                          {group.sourcePage.title}
                        </button>
                        <div className="wk-backlink-blocks">
                          {group.blocks.map((blk) => (
                            <div key={blk.uid} className="wk-backlink-block">
                              <NoteBlockContent block={blk} ctx={renderCtx} />
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Collapsible>
            </section>
          </article>
        )}
      </main>
    </div>
  );
}
