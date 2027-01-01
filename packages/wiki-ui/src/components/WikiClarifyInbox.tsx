/// <reference path="../styles.d.ts" />

import { useState } from "react";

import { CLARIFY_STATUS_LABELS, type ClarifyItemDto, type NotePageDto } from "../notes";
import "../styles/wiki-ui.css";

export interface WikiClarifyInboxProps {
  readonly items: readonly ClarifyItemDto[];
  readonly pagesByUid: ReadonlyMap<string, NotePageDto>;
  readonly loading: boolean;
  readonly submittingUid: string | null;
  readonly error: string | null;
  readonly privacyMasked?: boolean | undefined;
  readonly onResolve: (uid: string, answer: string, pageUid?: string) => Promise<void>;
  readonly onNavigatePage: (pageUid: string) => void;
}

function ClarifyCard({
  item,
  page,
  submitting,
  onResolve,
  onNavigatePage,
}: {
  readonly item: ClarifyItemDto;
  readonly page: NotePageDto | undefined;
  readonly submitting: boolean;
  readonly onResolve: (uid: string, answer: string, pageUid?: string) => Promise<void>;
  readonly onNavigatePage: (pageUid: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  const submitAnswer = async (answer: string) => {
    const clean = answer.trim();
    if (!clean) {
      setLocalError("请先填写或选择一个决定。");
      return;
    }
    setLocalError(null);
    try {
      await onResolve(item.uid, clean, item.pageUid ?? undefined);
      setDraft("");
    } catch {
      setLocalError("提交决定失败，请稍后重试。");
    }
  };

  return (
    <article className="wk-clarify-card" data-testid={`clarify-item-${item.uid}`}>
      <div className="wk-clarify-card-head">
        <span className="wk-pill wk-pill--warn">
          {CLARIFY_STATUS_LABELS[item.status] ?? item.status}
        </span>
        {page ? (
          <button
            type="button"
            className="wk-link-btn wk-clarify-page-link"
            onClick={() => onNavigatePage(page.uid)}
          >
            相关主题：{page.title}
          </button>
        ) : null}
      </div>

      <p className="wk-clarify-question">{item.question}</p>

      {item.evidence.length > 0 ? (
        <ul className="wk-clarify-evidence">
          {item.evidence.map((ev, idx) => (
            <li key={`${item.uid}-ev-${idx}`}>{ev}</li>
          ))}
        </ul>
      ) : null}

      {item.options.length > 0 ? (
        <div className="wk-clarify-options">
          {item.options.map((opt) => (
            <button
              key={opt}
              type="button"
              className="wk-btn wk-btn--xs"
              data-testid={`clarify-option-${item.uid}-${opt}`}
              disabled={submitting}
              onClick={() => void submitAnswer(opt)}
            >
              {opt}
            </button>
          ))}
        </div>
      ) : null}

      <div className="wk-clarify-form">
        <input
          type="text"
          className="wk-input"
          aria-label="输入你的决定"
          data-testid={`clarify-input-${item.uid}`}
          placeholder="输入你的决定，保存后将按你的判断更新记忆…"
          value={draft}
          disabled={submitting}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void submitAnswer(draft);
            }
          }}
        />
        <button
          type="button"
          className="wk-btn wk-btn--xs wk-btn--primary"
          data-testid={`clarify-submit-${item.uid}`}
          disabled={submitting || !draft.trim()}
          onClick={() => void submitAnswer(draft)}
        >
          {submitting ? "保存中…" : "确认决定"}
        </button>
      </div>

      {localError ? (
        <div className="wk-inline-error" role="alert">
          {localError}
        </div>
      ) : null}
    </article>
  );
}

export function WikiClarifyInbox({
  items,
  pagesByUid,
  loading,
  submittingUid,
  error,
  privacyMasked = false,
  onResolve,
  onNavigatePage,
}: WikiClarifyInboxProps) {
  return (
    <section className="wk-clarify-panel" data-testid="wiki-clarify-inbox" data-tour="knowledge-conflict-inbox" aria-label="等你决定">
      <div className="wk-clarify-head">
        <div>
          <h3>等你决定</h3>
          <p className="wk-muted-meta">
            仅由你本人确认并解决规则冲突或模糊记忆，助手不会擅自替你修改核心原则。
          </p>
        </div>
      </div>

      {error ? (
        <div className="wk-inline-error" role="alert">
          {error}
        </div>
      ) : null}

      {loading && items.length === 0 ? (
        <p className="wk-empty-hint">正在读取待决定事项…</p>
      ) : items.length === 0 ? (
        <div className="wk-empty-box">
          <p className="wk-empty-title">当前没有需要你决定的事项</p>
          <p className="wk-empty-hint">整理对话发现规则冲突或重要变更时，会在这里等你拍板。</p>
        </div>
      ) : (
        <div
          className={privacyMasked ? "wk-clarify-list wk-maskable" : "wk-clarify-list"}
          data-testid="wiki-clarify-list"
        >
          {items.map((item) => (
            <ClarifyCard
              key={item.uid}
              item={item}
              page={item.pageUid ? pagesByUid.get(item.pageUid) : undefined}
              submitting={submittingUid === item.uid}
              onResolve={onResolve}
              onNavigatePage={onNavigatePage}
            />
          ))}
        </div>
      )}
    </section>
  );
}
