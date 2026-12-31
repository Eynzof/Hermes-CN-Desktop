/// <reference path="../styles.d.ts" />
/**
 * Brand-neutral inline block renderer and outline tree component.
 * Never uses `dangerouslySetInnerHTML`. External links are validated by `isSafeWikiHref`.
 */

import { Fragment, useEffect, useState, type ReactNode } from "react";

import {
  isBlockSuperseded,
  noteBlockImageWidth,
  parseNoteBlock,
  type IndexedNotesGraph,
  type NoteBlockDto,
  type NoteChildView,
  type NoteInline,
  type UserNameMap,
} from "../notes";
import "../styles/wiki-ui.css";
import { Collapsible, CollapsibleChevron } from "./Collapsible";
import { isSafeWikiHref } from "./safe-href";

export type ResolveImageDataUrlFn = (src: string) => Promise<string | null>;

export interface NoteRenderContext {
  readonly indexed: IndexedNotesGraph;
  readonly userNames?: UserNameMap | undefined;
  readonly isReadOnly?: boolean | undefined;
  readonly privacyMasked?: boolean | undefined;
  readonly resolveImageDataUrl?: ResolveImageDataUrlFn | undefined;
  readonly onNavigatePageTitle?: ((title: string) => void) | undefined;
  readonly onNavigatePageUid?: ((pageUid: string, blockUid?: string) => void) | undefined;
  readonly onToggleTodo?: ((block: NoteBlockDto, nextDone: boolean) => void | Promise<void>) | undefined;
  readonly onOpenExternalLinkUrl?: ((url: string) => void | Promise<void>) | undefined;
  readonly onOpenDeepLink?: ((canonicalPath: string) => void | Promise<void>) | undefined;
}

function ResolvedNoteImage({
  src,
  alt,
  width,
  resolveImageDataUrl,
}: {
  readonly src: string;
  readonly alt: string;
  readonly width: number | null;
  readonly resolveImageDataUrl: ResolveImageDataUrlFn;
}) {
  const [state, setState] = useState<{ dataUrl: string | null; loading: boolean; failed: boolean }>({
    dataUrl: null,
    loading: true,
    failed: false,
  });

  useEffect(() => {
    let active = true;
    setState({ dataUrl: null, loading: true, failed: false });
    void resolveImageDataUrl(src)
      .then((dataUrl) => {
        if (!active) return;
        setState({ dataUrl, loading: false, failed: dataUrl === null });
      })
      .catch(() => {
        if (!active) return;
        setState({ dataUrl: null, loading: false, failed: true });
      });
    return () => {
      active = false;
    };
  }, [resolveImageDataUrl, src]);

  if (state.dataUrl !== null) {
    return (
      <span className="wk-note-img-wrap" data-testid="note-resolved-image">
        <img
          src={state.dataUrl}
          alt={alt || "笔记图片"}
          className="wk-note-img"
          style={width !== null ? { maxWidth: `${Math.min(Math.max(width, 80), 960)}px` } : undefined}
        />
      </span>
    );
  }

  return (
    <span className="wk-note-img-placeholder" data-testid="note-image-placeholder">
      {state.loading ? "图片加载中…" : state.failed ? `图片加载失败（${alt || "附件"}）` : `图片（${alt || "附件"}）`}
    </span>
  );
}

function renderNoteInlineNodes(
  nodes: readonly NoteInline[],
  block: NoteBlockDto,
  ctx: NoteRenderContext,
  keyPrefix: string,
  brefDepth = 0,
): ReactNode[] {
  const names = ctx.userNames ?? {};
  return nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (node.t) {
      case "text":
        return <Fragment key={key}>{node.v}</Fragment>;
      case "br":
        return <br key={key} />;
      case "attr":
        return (
          <button
            key={key}
            type="button"
            className="wk-note-attr"
            onClick={() => ctx.onNavigatePageTitle?.(node.title)}
          >
            {node.title}::
          </button>
        );
      case "todo":
        return (
          <input
            key={key}
            type="checkbox"
            className="wk-note-todo-checkbox"
            data-testid={`note-todo-checkbox-${block.uid}`}
            checked={node.done}
            disabled={Boolean(ctx.isReadOnly) || ctx.onToggleTodo === undefined}
            aria-label={node.done ? "标为未完成" : "标为已完成"}
            onChange={(event) => {
              event.stopPropagation();
              void Promise.resolve(ctx.onToggleTodo?.(block, !node.done)).catch(() => {});
            }}
          />
        );
      case "page":
        return (
          <button
            key={key}
            type="button"
            className="wk-note-wikilink"
            data-testid={`note-wikilink-${node.title}`}
            onClick={() => ctx.onNavigatePageTitle?.(node.title)}
          >
            {renderNoteInlineNodes(node.kids, block, ctx, `${key}-p`, brefDepth)}
          </button>
        );
      case "alias-page":
        return (
          <button
            key={key}
            type="button"
            className="wk-note-wikilink"
            title={ctx.privacyMasked ? undefined : `页面：${node.title}`}
            onClick={() => ctx.onNavigatePageTitle?.(node.title)}
          >
            {renderNoteInlineNodes(node.kids, block, ctx, `${key}-ap`, brefDepth)}
          </button>
        );
      case "tag":
        return (
          <button
            key={key}
            type="button"
            className="wk-note-tag"
            data-testid={`note-tag-${node.title}`}
            onClick={() => ctx.onNavigatePageTitle?.(node.title)}
          >
            #{node.title}
          </button>
        );
      case "bref":
      case "embed": {
        const target = ctx.indexed.blocks.get(node.uid);
        if (!target || brefDepth >= 2) {
          return (
            <span key={key} className="wk-note-bref wk-note-bref--missing">
              (({node.uid}))
            </span>
          );
        }
        return (
          <button
            key={key}
            type="button"
            className={node.t === "embed" ? "wk-note-embed" : "wk-note-bref"}
            data-testid={`note-bref-${node.uid}`}
            title="跳转到源块所在页面"
            onClick={() => ctx.onNavigatePageUid?.(target.pageUid, target.uid)}
          >
            {renderNoteInlineNodes(
              parseNoteBlock(target.string),
              target,
              ctx,
              `${key}-br`,
              brefDepth + 1,
            )}
          </button>
        );
      }
      case "alias-block": {
        const target = ctx.indexed.blocks.get(node.uid);
        return (
          <button
            key={key}
            type="button"
            className="wk-note-bref"
            onClick={() => {
              if (target) ctx.onNavigatePageUid?.(target.pageUid, target.uid);
            }}
          >
            {renderNoteInlineNodes(node.kids, block, ctx, `${key}-ab`, brefDepth)}
          </button>
        );
      }
      case "button":
        return (
          <span key={key} className="wk-note-macro-pill">
            {node.v}
          </span>
        );
      case "bold":
        return (
          <strong key={key}>
            {renderNoteInlineNodes(node.kids, block, ctx, `${key}-b`, brefDepth)}
          </strong>
        );
      case "italic":
        return (
          <em key={key}>
            {renderNoteInlineNodes(node.kids, block, ctx, `${key}-i`, brefDepth)}
          </em>
        );
      case "hl":
        return (
          <mark key={key} className="wk-note-hl">
            {renderNoteInlineNodes(node.kids, block, ctx, `${key}-h`, brefDepth)}
          </mark>
        );
      case "strike":
        return (
          <del key={key}>
            {renderNoteInlineNodes(node.kids, block, ctx, `${key}-s`, brefDepth)}
          </del>
        );
      case "code":
        return (
          <code key={key} className="wk-md-inline-code">
            {node.v}
          </code>
        );
      case "codeblock":
        return (
          <div key={key} className="wk-md-codeblock wk-note-codeblock">
            {node.lang !== "" ? <div className="wk-md-codeblock-lang">{node.lang}</div> : null}
            <pre className="wk-md-pre">
              <code>{node.v}</code>
            </pre>
          </div>
        );
      case "math":
        return (
          <code key={key} className="wk-note-math">
            {node.v}
          </code>
        );
      case "link": {
        if (node.href.startsWith("user:")) {
          const userId = node.href.slice(5);
          const resolvedName = names[userId];
          return (
            <span
              key={key}
              className="wk-note-mention"
              data-testid={`note-mention-${userId}`}
              title={ctx.privacyMasked ? undefined : `成员 ID: ${userId}`}
            >
              {resolvedName ? `@${resolvedName}` : renderNoteInlineNodes(node.kids, block, ctx, `${key}-u`, brefDepth)}
            </span>
          );
        }
        if (isSafeWikiHref(node.href)) {
          const isRelative = node.href.startsWith("/");
          return (
            <button
              key={key}
              type="button"
              className="wk-link-btn"
              title={ctx.privacyMasked ? undefined : node.href}
              onClick={() => {
                if (isRelative) {
                  void Promise.resolve(ctx.onOpenDeepLink?.(node.href)).catch(() => {});
                } else {
                  void Promise.resolve(ctx.onOpenExternalLinkUrl?.(node.href)).catch(() => {});
                }
              }}
            >
              {renderNoteInlineNodes(node.kids, block, ctx, `${key}-l`, brefDepth)}
            </button>
          );
        }
        return (
          <span key={key} className="wk-blocked-link">
            {renderNoteInlineNodes(node.kids, block, ctx, `${key}-bl`, brefDepth)}（链接已拦截）
          </span>
        );
      }
      case "url": {
        if (isSafeWikiHref(node.href)) {
          return (
            <button
              key={key}
              type="button"
              className="wk-link-btn"
              title={ctx.privacyMasked ? undefined : node.href}
              onClick={() =>
                void Promise.resolve(ctx.onOpenExternalLinkUrl?.(node.href)).catch(() => {})
              }
            >
              {node.href}
            </button>
          );
        }
        return (
          <span key={key} className="wk-blocked-link">
            链接已拦截
          </span>
        );
      }
      case "img": {
        if (ctx.resolveImageDataUrl) {
          return (
            <ResolvedNoteImage
              key={key}
              src={node.src}
              alt={node.alt}
              width={noteBlockImageWidth(block, node.src)}
              resolveImageDataUrl={ctx.resolveImageDataUrl}
            />
          );
        }
        if (isSafeWikiHref(node.src) && /^https?:\/\//i.test(node.src.trim())) {
          return (
            <button
              key={key}
              type="button"
              className="wk-link-btn"
              title={ctx.privacyMasked ? undefined : node.src}
              onClick={() =>
                void Promise.resolve(ctx.onOpenExternalLinkUrl?.(node.src)).catch(() => {})
              }
            >
              [外链图片：{node.alt || node.src}]
            </button>
          );
        }
        return (
          <span key={key} className="wk-note-img-placeholder" data-testid="note-image-placeholder">
            图片（{node.alt || "附件"}）
          </span>
        );
      }
      case "media":
        return (
          <span key={key} className="wk-note-macro-pill">
            {node.kind.toUpperCase()}：{node.src}
          </span>
        );
    }
  });
}

export function NoteBlockContent({
  block,
  ctx,
}: {
  readonly block: NoteBlockDto;
  readonly ctx: NoteRenderContext;
}) {
  const tokens = parseNoteBlock(block.string);
  const headingClass =
    block.heading === 1
      ? "wk-note-text wk-note-h1"
      : block.heading === 2
        ? "wk-note-text wk-note-h2"
        : block.heading === 3
          ? "wk-note-text wk-note-h3"
          : "wk-note-text";
  const alignStyle = block.textAlign !== undefined ? { textAlign: block.textAlign } : undefined;
  return (
    <div className={headingClass} style={alignStyle}>
      {tokens.length === 0 ? (
        <span className="wk-note-empty-line">（空块）</span>
      ) : (
        renderNoteInlineNodes(tokens, block, ctx, block.uid)
      )}
    </div>
  );
}

export interface NoteBlockTreeEditProps {
  readonly editMode: boolean;
  readonly editingBlockUid: string | null;
  readonly editingDraft: string;
  readonly saving: boolean;
  readonly onStartEdit: (block: NoteBlockDto) => void;
  readonly onChangeDraft: (next: string) => void;
  readonly onSaveEdit: (block: NoteBlockDto) => void;
  readonly onCancelEdit: () => void;
  readonly onAddSibling: (block: NoteBlockDto) => void;
  readonly onAddChild: (block: NoteBlockDto) => void;
  readonly onDeleteBlock: (block: NoteBlockDto) => void;
}

export function NoteBlockTree({
  parentUid,
  parentViewType,
  ctx,
  editProps,
  depth = 0,
  bare = false,
}: {
  readonly parentUid: string;
  readonly parentViewType?: NoteChildView | undefined;
  readonly ctx: NoteRenderContext;
  readonly editProps?: NoteBlockTreeEditProps | undefined;
  readonly depth?: number | undefined;
  readonly bare?: boolean | undefined;
}) {
  const children = ctx.indexed.kids.get(parentUid) ?? [];
  const [collapsedMap, setCollapsedMap] = useState<ReadonlyMap<string, boolean>>(() => new Map());

  if (children.length === 0) return null;

  const isCollapsed = (block: NoteBlockDto) => {
    const override = collapsedMap.get(block.uid);
    return override !== undefined ? override : !block.open;
  };

  const toggleCollapse = (block: NoteBlockDto) => {
    const current = isCollapsed(block);
    setCollapsedMap((prev) => new Map(prev).set(block.uid, !current));
  };

  const listClassFor = (viewType: NoteChildView | undefined) =>
    viewType === "document"
      ? "wk-note-tree wk-note-tree--document"
      : viewType === "numbered"
        ? "wk-note-tree wk-note-tree--numbered"
        : "wk-note-tree";

  const nodes = children.map((block, index) => {
    const subChildren = ctx.indexed.kids.get(block.uid) ?? [];
    const hasChildren = subChildren.length > 0;
    const collapsed = isCollapsed(block);
    const superseded = isBlockSuperseded(block);
    const isEditing = editProps?.editMode === true && editProps.editingBlockUid === block.uid;

    return (
      <div
        key={block.uid}
        className={superseded ? "wk-note-node wk-note-node--superseded" : "wk-note-node"}
        data-testid={`note-block-${block.uid}`}
        data-block-status={superseded ? "superseded" : "active"}
      >
        <div className="wk-note-row">
          <div className="wk-note-gutter">
            {hasChildren ? (
              <button
                type="button"
                className="wk-note-collapse-btn"
                data-testid={`note-collapse-${block.uid}`}
                aria-label={collapsed ? "展开子块" : "折叠子块"}
                aria-expanded={!collapsed}
                onClick={() => toggleCollapse(block)}
              >
                <CollapsibleChevron open={!collapsed} size={12} speed="fast" />
              </button>
            ) : (
              <span className="wk-note-collapse-spacer" aria-hidden="true" />
            )}

            {parentViewType === "document" ? null : parentViewType === "numbered" ? (
              <span className="wk-note-number">{index + 1}.</span>
            ) : (
              <span
                className={
                  hasChildren && collapsed
                    ? "wk-note-bullet wk-note-bullet--collapsed"
                    : "wk-note-bullet"
                }
                aria-hidden="true"
              />
            )}
          </div>

          <div className="wk-note-body">
            {isEditing && editProps !== undefined ? (
              <div className="wk-note-inline-editor" data-testid={`note-editor-${block.uid}`}>
                <textarea
                  className="wk-textarea wk-note-editor-textarea"
                  aria-label="编辑块内容"
                  rows={Math.min(8, Math.max(2, editProps.editingDraft.split("\n").length))}
                  value={editProps.editingDraft}
                  disabled={editProps.saving}
                  autoFocus
                  onChange={(event) => editProps.onChangeDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                      event.preventDefault();
                      editProps.onSaveEdit(block);
                    } else if (event.key === "Escape") {
                      event.preventDefault();
                      editProps.onCancelEdit();
                    }
                  }}
                />
                <div className="wk-note-inline-editor-actions">
                  <button
                    type="button"
                    className="wk-btn wk-btn--xs wk-btn--primary"
                    data-testid={`note-save-block-${block.uid}`}
                    disabled={editProps.saving}
                    onClick={() => editProps.onSaveEdit(block)}
                  >
                    {editProps.saving ? "保存中…" : "保存"}
                  </button>
                  <button
                    type="button"
                    className="wk-btn wk-btn--xs"
                    disabled={editProps.saving}
                    onClick={editProps.onCancelEdit}
                  >
                    取消
                  </button>
                </div>
              </div>
            ) : (
              <div className="wk-note-content-row">
                <div
                  className={[
                    "wk-note-content-main",
                    superseded ? "wk-note-content-main--superseded" : "",
                    editProps?.editMode === true ? "wk-note-content-main--editable" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  onDoubleClick={() => {
                    if (editProps?.editMode === true) {
                      editProps.onStartEdit(block);
                    }
                  }}
                >
                  <NoteBlockContent block={block} ctx={ctx} />
                  {superseded ? (
                    <span className="wk-note-superseded-tag" title="此事实已被较新记录替代">
                      历史替代
                    </span>
                  ) : null}
                </div>

                {editProps?.editMode === true ? (
                  <div className="wk-note-edit-ops" data-testid={`note-block-ops-${block.uid}`}>
                    <button
                      type="button"
                      className="wk-btn wk-btn--xs wk-btn--ghost"
                      data-testid={`note-edit-block-${block.uid}`}
                      disabled={editProps.saving}
                      onClick={() => editProps.onStartEdit(block)}
                    >
                      修改
                    </button>
                    <button
                      type="button"
                      className="wk-btn wk-btn--xs wk-btn--ghost"
                      data-testid={`note-add-sibling-${block.uid}`}
                      disabled={editProps.saving}
                      onClick={() => editProps.onAddSibling(block)}
                    >
                      +同级
                    </button>
                    <button
                      type="button"
                      className="wk-btn wk-btn--xs wk-btn--ghost"
                      data-testid={`note-add-child-${block.uid}`}
                      disabled={editProps.saving}
                      onClick={() => editProps.onAddChild(block)}
                    >
                      +子块
                    </button>
                    <button
                      type="button"
                      className="wk-btn wk-btn--xs wk-btn--ghost wk-note-delete-op"
                      data-testid={`note-delete-block-${block.uid}`}
                      disabled={editProps.saving}
                      onClick={() => editProps.onDeleteBlock(block)}
                    >
                      删除
                    </button>
                  </div>
                ) : null}
              </div>
            )}
          </div>
        </div>

        {hasChildren ? (
          <Collapsible
            open={!collapsed}
            speed="fast"
            className={listClassFor(block.viewType)}
            innerClassName="wk-note-tree-collapsible-inner"
            dataDepth={depth + 1}
          >
            <NoteBlockTree
              parentUid={block.uid}
              parentViewType={block.viewType}
              ctx={ctx}
              editProps={editProps}
              depth={depth + 1}
              bare
            />
          </Collapsible>
        ) : null}
      </div>
    );
  });

  if (bare) {
    return <div className="wk-note-tree-stack">{nodes}</div>;
  }

  return (
    <div className={listClassFor(parentViewType)} data-depth={depth}>
      {nodes}
    </div>
  );
}
