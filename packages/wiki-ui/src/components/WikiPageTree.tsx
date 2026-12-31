/// <reference path="../styles.d.ts" />

import { useMemo, useState } from "react";

import { isDailyPage, type NotePageDto, type WikiSearchHitDto } from "../notes";
import "../styles/wiki-ui.css";
import { Collapsible, CollapsibleChevron } from "./Collapsible";

export interface WikiPageTreeProps {
  readonly pages: readonly NotePageDto[];
  readonly selectedPageUid: string | null;
  readonly searchQuery: string;
  readonly searchHits: readonly WikiSearchHitDto[] | null;
  readonly searchLoading: boolean;
  readonly privacyMasked?: boolean | undefined;
  readonly onSearchQueryChange: (query: string) => void;
  readonly onSelectPage: (pageUid: string) => void;
}

interface TreeBranch {
  readonly page: NotePageDto;
  readonly children: readonly TreeBranch[];
}

function buildHierarchy(pages: readonly NotePageDto[]): TreeBranch[] {
  const byUid = new Map(pages.map((p) => [p.uid, p]));
  const childrenByParent = new Map<string, NotePageDto[]>();
  const roots: NotePageDto[] = [];

  for (const page of pages) {
    const parentUid = page.parentUid;
    if (parentUid && byUid.has(parentUid) && parentUid !== page.uid) {
      let list = childrenByParent.get(parentUid);
      if (!list) {
        list = [];
        childrenByParent.set(parentUid, list);
      }
      list.push(page);
    } else {
      roots.push(page);
    }
  }

  const sortPages = (list: NotePageDto[]) =>
    list.sort((a, b) => {
      const aHub = a.kind === "hub" ? 0 : 1;
      const bHub = b.kind === "hub" ? 0 : 1;
      if (aHub !== bHub) return aHub - bHub;
      return b.updatedAt - a.updatedAt || a.title.localeCompare(b.title, "zh-CN");
    });

  const visit = (page: NotePageDto, seen: Set<string>): TreeBranch => {
    seen.add(page.uid);
    const kids = sortPages([...(childrenByParent.get(page.uid) ?? [])]).filter((c) => !seen.has(c.uid));
    return {
      page,
      children: kids.map((c) => visit(c, seen)),
    };
  };

  const seen = new Set<string>();
  return sortPages(roots).map((root) => visit(root, seen));
}

function TreeBranchNode({
  branch,
  selectedPageUid,
  depth,
  privacyMasked,
  onSelectPage,
}: {
  readonly branch: TreeBranch;
  readonly selectedPageUid: string | null;
  readonly depth: number;
  readonly privacyMasked: boolean;
  readonly onSelectPage: (pageUid: string) => void;
}) {
  const hasChildren = branch.children.length > 0;
  const [expanded, setExpanded] = useState(depth < 1);
  const active = selectedPageUid === branch.page.uid;

  return (
    <div className="wk-tree-node">
      <div
        className="wk-tree-row"
        style={{ paddingLeft: `${8 + depth * 12}px` }}
        data-active={active ? "true" : undefined}
      >
        {hasChildren ? (
          <button
            type="button"
            className="wk-note-collapse-btn"
            aria-label={expanded ? `收起 ${branch.page.title}` : `展开 ${branch.page.title}`}
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
          >
            <CollapsibleChevron open={expanded} size={12} speed="fast" />
          </button>
        ) : (
          <span className="wk-note-collapse-spacer" aria-hidden="true" />
        )}
        <button
          type="button"
          className="wk-tree-btn"
          data-testid={`wiki-page-item-${branch.page.uid}`}
          data-active={active ? "true" : undefined}
          title={privacyMasked ? undefined : (branch.page.summary || branch.page.title)}
          onClick={() => onSelectPage(branch.page.uid)}
        >
          <span className="wk-tree-label">{branch.page.title}</span>
          {branch.page.kind === "hub" ? <span className="wk-tree-badge">总览</span> : null}
        </button>
      </div>
      {hasChildren ? (
        <Collapsible open={expanded} speed="fast">
          <div className="wk-tree-children">
            {branch.children.map((child) => (
              <TreeBranchNode
                key={child.page.uid}
                branch={child}
                selectedPageUid={selectedPageUid}
                depth={depth + 1}
                privacyMasked={privacyMasked}
                onSelectPage={onSelectPage}
              />
            ))}
          </div>
        </Collapsible>
      ) : null}
    </div>
  );
}

export function WikiPageTree({
  pages,
  selectedPageUid,
  searchQuery,
  searchHits,
  searchLoading,
  privacyMasked = false,
  onSearchQueryChange,
  onSelectPage,
}: WikiPageTreeProps) {
  const [dailyOpen, setDailyOpen] = useState(false);

  const { pinned, regularBranches, dailyPages } = useMemo(() => {
    const pinnedList: NotePageDto[] = [];
    const regularList: NotePageDto[] = [];
    const dailyList: NotePageDto[] = [];
    for (const page of pages) {
      if (page.pinned) pinnedList.push(page);
      else if (isDailyPage(page)) dailyList.push(page);
      else regularList.push(page);
    }
    pinnedList.sort((a, b) => b.updatedAt - a.updatedAt);
    dailyList.sort((a, b) => b.updatedAt - a.updatedAt);
    return {
      pinned: pinnedList,
      regularBranches: buildHierarchy(regularList),
      dailyPages: dailyList,
    };
  }, [pages]);

  const trimmed = searchQuery.trim();
  const localMatches = useMemo(() => {
    if (!trimmed) return [];
    const q = trimmed.toLowerCase();
    return pages.filter(
      (p) =>
        p.title.toLowerCase().includes(q) ||
        (p.aliases?.some((a) => a.toLowerCase().includes(q)) ?? false),
    );
  }, [pages, trimmed]);

  return (
    <aside className="wk-sidebar" aria-label="知识库页面导航">
      <div className="wk-search-box">
        <input
          type="search"
          className={privacyMasked ? "wk-input wk-search-input wk-maskable" : "wk-input wk-search-input"}
          aria-label="搜索知识库"
          data-testid="wiki-search-input"
          placeholder="搜索页面、别名或正文…"
          value={searchQuery}
          onChange={(e) => onSearchQueryChange(e.target.value)}
        />
      </div>

      <div className={privacyMasked ? "wk-sidebar-scroll wk-maskable" : "wk-sidebar-scroll"} data-testid="wiki-sidebar-scroll">
        {trimmed ? (
          <div className="wk-tree-section" data-testid="wiki-search-results">
            <div className="wk-tree-heading">
              {searchLoading ? "搜索中…" : "搜索结果"}
            </div>
            {searchHits && searchHits.length > 0 ? (
              searchHits.map((hit) => (
                <button
                  key={`${hit.pageUid}:${hit.blockUid}`}
                  type="button"
                  className="wk-search-hit"
                  data-testid={`wiki-search-hit-${hit.pageUid}`}
                  onClick={() => onSelectPage(hit.pageUid)}
                >
                  <strong>{hit.pageTitle}</strong>
                  <span>{hit.snippet}</span>
                </button>
              ))
            ) : localMatches.length > 0 ? (
              localMatches.map((page) => (
                <button
                  key={page.uid}
                  type="button"
                  className="wk-search-hit"
                  data-testid={`wiki-search-hit-${page.uid}`}
                  onClick={() => onSelectPage(page.uid)}
                >
                  <strong>{page.title}</strong>
                  {page.summary ? <span>{page.summary}</span> : null}
                </button>
              ))
            ) : !searchLoading ? (
              <p className="wk-empty-hint wk-sidebar-empty">未找到匹配内容。</p>
            ) : null}
          </div>
        ) : (
          <>
            {pinned.length > 0 ? (
              <div className="wk-tree-section">
                <div className="wk-tree-heading">置顶与核心规则</div>
                {pinned.map((page) => (
                  <button
                    key={page.uid}
                    type="button"
                    className="wk-tree-btn wk-tree-btn--pinned"
                    data-testid={`wiki-page-item-${page.uid}`}
                    data-active={selectedPageUid === page.uid ? "true" : undefined}
                    onClick={() => onSelectPage(page.uid)}
                  >
                    <span className="wk-tree-label">{page.title}</span>
                    <span className="wk-tree-badge">置顶</span>
                  </button>
                ))}
              </div>
            ) : null}

            <div className="wk-tree-section">
              <div className="wk-tree-heading">主题目录（{regularBranches.length}）</div>
              {regularBranches.length === 0 ? (
                <p className="wk-empty-hint wk-sidebar-empty">暂无主题页面。</p>
              ) : (
                regularBranches.map((branch) => (
                  <TreeBranchNode
                    key={branch.page.uid}
                    branch={branch}
                    selectedPageUid={selectedPageUid}
                    depth={0}
                    privacyMasked={privacyMasked}
                    onSelectPage={onSelectPage}
                  />
                ))
              )}
            </div>

            {dailyPages.length > 0 ? (
              <div className="wk-tree-section">
                <button
                  type="button"
                  className="wk-tree-collapse-heading"
                  aria-expanded={dailyOpen}
                  onClick={() => setDailyOpen((prev) => !prev)}
                >
                  <CollapsibleChevron open={dailyOpen} size={12} speed="fast" />
                  <span>日志页（{dailyPages.length}）</span>
                </button>
                <Collapsible open={dailyOpen} speed="fast">
                  {dailyPages.map((page) => (
                    <button
                      key={page.uid}
                      type="button"
                      className="wk-tree-btn"
                      data-testid={`wiki-page-item-${page.uid}`}
                      data-active={selectedPageUid === page.uid ? "true" : undefined}
                      onClick={() => onSelectPage(page.uid)}
                    >
                      <span className="wk-tree-label">{page.title}</span>
                    </button>
                  ))}
                </Collapsible>
              </div>
            ) : null}
          </>
        )}
      </div>
    </aside>
  );
}
