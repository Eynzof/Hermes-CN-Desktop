import { useCallback, useState } from "react";
import { AiGitBranchIcon, CtrlCloseIcon } from "@hermes/icons";
import { LoadingIndicator } from "@hermes/shared-ui";
import { humanizeGatewayError } from "@/lib/gateway-result";
import type { BtwItem } from "@/stores/btw";
import { MarkdownText } from "./markdown-renderer";
import s from "./btw-panel.module.css";

export interface BtwPanelProps {
  items: readonly BtwItem[];
  open: boolean;
  loadingCount?: number;
  onSetOpen: (open: boolean) => void;
  onDismiss: (id: string) => void;
  onClearAll?: () => void;
  onRetry?: (question: string, replaceItemId?: string) => void | Promise<void>;
  onFork?: (item: BtwItem) => void | Promise<void>;
}

export function BtwPanel({
  items,
  open,
  loadingCount = 0,
  onSetOpen,
  onDismiss,
  onClearAll,
  onRetry,
  onFork,
}: BtwPanelProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [forkingId, setForkingId] = useState<string | null>(null);
  const [forkErrorById, setForkErrorById] = useState<Record<string, string>>({});

  const handleCopy = useCallback(async (item: BtwItem) => {
    const content = item.answer || item.error || "";
    if (!content) return;
    try {
      await navigator.clipboard?.writeText(content);
      setCopiedId(item.id);
      window.setTimeout(() => {
        setCopiedId((current) => (current === item.id ? null : current));
      }, 1500);
    } catch {
      // Clipboard API unavailable in headless environment; ignore quietly.
    }
  }, []);

  const handleFork = useCallback(
    async (item: BtwItem) => {
      if (!onFork || forkingId) return;
      setForkingId(item.id);
      setForkErrorById((prev) => {
        if (!(item.id in prev)) return prev;
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
      try {
        await onFork(item);
      } catch (error) {
        setForkErrorById((prev) => ({
          ...prev,
          [item.id]: humanizeGatewayError(error),
        }));
      } finally {
        setForkingId((current) => (current === item.id ? null : current));
      }
    },
    [forkingId, onFork],
  );

  if (items.length === 0) return null;

  if (!open) {
    return (
      <div className={s.collapsedBar} data-testid="btw-collapsed-bar">
        <button
          type="button"
          className={s.collapsedButton}
          onClick={() => onSetOpen(true)}
          aria-label="展开侧边提问"
        >
          {loadingCount > 0 ? <LoadingIndicator size="xs" /> : null}
          <span>{loadingCount > 0 ? `侧边问进行中（${loadingCount}）` : `侧边问 · ${items.length} 条`}</span>
        </button>
      </div>
    );
  }

  return (
    <aside
      className={s.panel}
      aria-label="侧边快速提问"
      data-testid="btw-panel"
    >
      <div className={s.header}>
        <div className={s.headerTitle}>
          <span className={s.badge}>/btw</span>
          <span className={s.titleText}>侧边快速提问</span>
          <span className={s.subtitle}>不影响主回复与上下文</span>
        </div>
        <div className={s.headerActions}>
          {items.length > 1 && onClearAll ? (
            <button
              type="button"
              className={s.headerBtn}
              onClick={onClearAll}
              aria-label="清空全部侧边提问"
            >
              清空
            </button>
          ) : null}
          <button
            type="button"
            className={s.headerBtn}
            onClick={() => onSetOpen(false)}
            aria-label="收起侧边提问"
          >
            收起
          </button>
        </div>
      </div>

      <div className={s.list}>
        {items.map((item) => {
          const isCopied = copiedId === item.id;
          const isForking = forkingId === item.id;
          const forkError = forkErrorById[item.id];
          return (
            <article
              key={item.id}
              className={s.item}
              data-status={item.status}
              data-testid={`btw-item-${item.id}`}
            >
              <div className={s.itemHead}>
                <div className={s.question} title={item.question}>
                  {item.question}
                </div>
                <button
                  type="button"
                  className={s.dismissBtn}
                  onClick={() => onDismiss(item.id)}
                  aria-label="关闭此条侧边提问"
                  title="关闭"
                >
                  <CtrlCloseIcon size={12} aria-hidden="true" />
                </button>
              </div>

              {item.status === "loading" ? (
                <div className={s.loadingRow} role="status">
                  <LoadingIndicator size="xs" />
                  <span>正在基于当前对话快照思考…</span>
                </div>
              ) : item.status === "error" ? (
                <div className={s.errorRow} role="alert">
                  <span>{item.error || "侧边提问失败"}</span>
                  {onRetry ? (
                    <button
                      type="button"
                      className={s.actionBtn}
                      onClick={() => void onRetry(item.question, item.id)}
                    >
                      重试
                    </button>
                  ) : null}
                </div>
              ) : (
                <div className={s.answer}>
                  <MarkdownText text={item.answer} />
                </div>
              )}

              {forkError ? (
                <div className={s.forkError} role="alert">
                  {forkError}
                </div>
              ) : null}

              {item.status === "complete" ? (
                <div className={s.itemActions}>
                  <button
                    type="button"
                    className={s.actionBtn}
                    onClick={() => void handleCopy(item)}
                  >
                    {isCopied ? "已复制" : "复制"}
                  </button>
                  {onFork ? (
                    <button
                      type="button"
                      className={s.actionBtn}
                      disabled={Boolean(forkingId)}
                      onClick={() => void handleFork(item)}
                    >
                      <AiGitBranchIcon size={12} aria-hidden="true" />
                      <span>{isForking ? "正在分叉…" : "转为分叉对话"}</span>
                    </button>
                  ) : null}
                </div>
              ) : null}
            </article>
          );
        })}
      </div>
    </aside>
  );
}
