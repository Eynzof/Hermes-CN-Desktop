import { useEffect, useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import {
  AiMemoryIcon,
  ChatDeleteIcon,
  CtrlCheckIcon,
  CtrlCloseIcon,
  ImRefreshIcon,
  SysWarnIcon,
} from "@hermes/icons";
import { Badge, Button, Dialog, LoadingState } from "@hermes/shared-ui";
import type {
  MemoryPendingActionResponse,
  MemoryPendingItem,
  MemoryPendingOperation,
} from "@hermes/protocol";
import {
  useApprovePendingMemory,
  useDiscardPendingMemory,
  useMemoryPending,
} from "@/hooks/use-memory-pending";
import {
  closePendingMemoryDialogAtom,
  pendingMemoryDialogAtom,
} from "@/stores/pending-memory";
import s from "./pending-memory-dialog.module.css";

export interface HighlightedSpan {
  match: boolean;
  text: string;
}

/**
 * Split `text` around `[start, start + length)` so patch previews highlight the
 * exact edited words rather than an earlier repeated occurrence.
 */
export function splitHighlightedRange(
  text: string | null | undefined,
  start: number,
  length: number,
): HighlightedSpan[] {
  const source = text ?? "";
  if (length <= 0 || start < 0 || start + length > source.length) {
    return [{ match: false, text: source }];
  }
  const segments: HighlightedSpan[] = [];
  if (start > 0) segments.push({ match: false, text: source.slice(0, start) });
  segments.push({ match: true, text: source.slice(start, start + length) });
  if (start + length < source.length) {
    segments.push({ match: false, text: source.slice(start + length) });
  }
  return segments;
}

export function splitHighlightedSpan(
  text: string | null | undefined,
  span: string | null | undefined,
): HighlightedSpan[] {
  const source = text ?? "";
  const needle = span ?? "";
  if (!needle) return [{ match: false, text: source }];
  const index = source.indexOf(needle);
  return index < 0
    ? [{ match: false, text: source }]
    : splitHighlightedRange(source, index, needle.length);
}

const AUTO_MEMORY_SUMMARY_RE =
  /^(?:add to|remove from|patch(?:\s+in)?|replace(?:\s+in)?)\s+(?:memory|user profile)(?:\s*:|$)/i;

export function shouldHideOperationHead(
  item: MemoryPendingItem,
  operation: MemoryPendingOperation,
): boolean {
  if (item.operations.length !== 1) return false;
  if (operation.target !== item.target || operation.action !== item.action) return false;
  if (operation.stale) return false;
  if (!operation.pinned && operation.action !== "add") return false;
  return true;
}

export function shouldShowItemSummary(item: MemoryPendingItem): boolean {
  const summary = item.summary.trim();
  if (!summary) return false;
  if (item.operations.length === 1 && AUTO_MEMORY_SUMMARY_RE.test(summary)) {
    return false;
  }
  return true;
}

function trimEntrySpans(spans: HighlightedSpan[]): HighlightedSpan[] {
  const cleaned = spans.filter((seg) => seg.text.length > 0).map((seg) => ({ ...seg }));
  while (cleaned.length > 0) {
    const trimmed = cleaned[0]!.text.replace(/^\s+/, "");
    if (trimmed.length === 0) {
      cleaned.shift();
    } else {
      cleaned[0]!.text = trimmed;
      break;
    }
  }
  while (cleaned.length > 0) {
    const last = cleaned[cleaned.length - 1]!;
    const trimmed = last.text.replace(/\s+$/, "");
    if (trimmed.length === 0) {
      cleaned.pop();
    } else {
      last.text = trimmed;
      break;
    }
  }
  return cleaned;
}

/**
 * Split diff text into highlighted entries around Hermes's `§` delimiter while
 * preserving exact patch highlight offsets computed on the raw string.
 */
export function splitDiffEntries(
  text: string | null | undefined,
  highlight?: { start: number; length: number },
): HighlightedSpan[][] {
  const source = text ?? "";
  const segments = highlight
    ? splitHighlightedRange(source, highlight.start, highlight.length)
    : [{ match: false, text: source }];

  if (!source.includes("§")) {
    return [segments];
  }

  const rawEntries: HighlightedSpan[][] = [[]];
  for (const segment of segments) {
    if (!segment.text.includes("§")) {
      if (segment.text.length > 0) {
        rawEntries[rawEntries.length - 1]!.push(segment);
      }
      continue;
    }
    const parts = segment.text.split("§");
    parts.forEach((part, index) => {
      if (index > 0) {
        rawEntries.push([]);
      }
      if (part.length > 0) {
        rawEntries[rawEntries.length - 1]!.push({ match: segment.match, text: part });
      }
    });
  }

  const entries = rawEntries
    .map(trimEntrySpans)
    .filter((entry) => entry.length > 0);

  return entries.length > 0 ? entries : [[{ match: false, text: "" }]];
}

function targetBadgeLabel(target: string): string {
  if (target === "memory") return "MEMORY.md";
  if (target === "user") return "USER.md";
  return target || "MEMORY.md";
}

function actionBadgeMeta(action: string): {
  label: string;
  tone: "success" | "danger" | "warning" | "accent" | "neutral";
} {
  switch (action) {
    case "add":
      return { label: "新增", tone: "success" };
    case "patch":
      return { label: "修改", tone: "accent" };
    case "replace":
      return { label: "替换", tone: "warning" };
    case "remove":
      return { label: "删除", tone: "danger" };
    case "batch":
      return { label: "批量变更", tone: "accent" };
    default:
      return { label: action || "变更", tone: "neutral" };
  }
}

function originLabel(origin: string): string {
  if (origin === "background_review") return "后台记忆整理";
  if (origin === "foreground") return "对话写入";
  return origin.trim() || "未知来源";
}

function formatCreatedAt(ts: number): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - Math.floor(ts));
  if (diff < 60) return "刚刚";
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  return `${Math.floor(diff / 86400)} 天前`;
}

import { classifyOperationError } from "@/lib/error-normalizer";

function errorText(error: unknown, fallback: string): string {
  return classifyOperationError(error, {
    domain: "operation",
    fallbackTitle: fallback,
  }).title;
}

interface ActionFeedback {
  tone: "ok" | "warn" | "err";
  headline: string;
  failed: Array<{ id: string; error: string }>;
  warnings: string[];
}

function feedbackFromAction(
  kind: "approve" | "discard",
  result: MemoryPendingActionResponse,
): ActionFeedback {
  const count = kind === "approve" ? (result.applied ?? 0) : (result.discarded ?? 0);
  const failed = result.failed ?? [];
  const warnings = result.warnings ?? [];
  const remaining = result.remaining ?? 0;

  if (failed.length > 0) {
    const verb = kind === "approve" ? "已批准写入" : "已丢弃";
    return {
      tone: count > 0 ? "warn" : "err",
      headline: `${verb} ${count} 条，另有 ${failed.length} 条失败（未写入项已保留在待审队列中，剩余 ${remaining} 条）。`,
      failed,
      warnings,
    };
  }
  if (warnings.length > 0) {
    return {
      tone: "warn",
      headline:
        kind === "approve"
          ? `已批准写入 ${count} 条记忆变更，附带 ${warnings.length} 条提示。`
          : `已丢弃 ${count} 条待审记忆，附带 ${warnings.length} 条提示。`,
      failed: [],
      warnings,
    };
  }
  return {
    tone: "ok",
    headline:
      kind === "approve"
        ? `已批准写入 ${count} 条记忆变更。`
        : `已丢弃 ${count} 条待审记忆，未修改记忆文件。`,
    failed: [],
    warnings: [],
  };
}

function renderHighlightedSpans(segments: HighlightedSpan[], tone: "add" | "remove") {
  return segments.map((segment, index) =>
    segment.match ? (
      <mark
        key={index}
        className={tone === "remove" ? s.diffMarkRemove : s.diffMarkAdd}
        data-highlight="true"
      >
        {segment.text}
      </mark>
    ) : (
      <span key={index}>{segment.text}</span>
    ),
  );
}

function DiffBlock({
  tone,
  label,
  sign,
  text,
  highlight,
}: {
  tone: "add" | "remove";
  label: string;
  sign: "+" | "-";
  text: string | null;
  highlight?: { start: number; length: number };
}) {
  const entries = splitDiffEntries(text, highlight);

  return (
    <div
      className={s.diffBlock}
      data-tone={tone}
      data-testid={`pending-memory-diff-${tone}`}
    >
      <div className={s.diffLabel}>
        <span aria-hidden="true">{sign}</span>
        <span>{label}</span>
      </div>
      {entries.length > 1 ? (
        <ul className={s.diffEntryList} data-testid={`pending-memory-diff-entries-${tone}`}>
          {entries.map((entry, entryIndex) => (
            <li key={entryIndex} className={s.diffEntryItem}>
              {renderHighlightedSpans(entry, tone)}
            </li>
          ))}
        </ul>
      ) : (
        <p className={s.diffContent}>
          {renderHighlightedSpans(entries[0] ?? [{ match: false, text: "" }], tone)}
        </p>
      )}
    </div>
  );
}

function OperationDiffView({
  operation,
  hideHead = false,
}: {
  operation: MemoryPendingOperation;
  hideHead?: boolean;
}) {
  const showBefore = operation.action !== "add" && operation.before !== null;
  const showAfter = operation.action !== "remove" && operation.after !== null;
  const isPatch = operation.action === "patch";
  const before = operation.before ?? "";
  const after = operation.after ?? "";
  const oldText = operation.old_text ?? "";
  const newText = operation.new_text ?? "";

  // Locate edited words once in `before`, then reuse offset in `after` so
  // repeated substrings highlight the edited spot instead of an earlier copy.
  const start = isPatch && oldText ? before.indexOf(oldText) : -1;
  const beforeMatch = start >= 0 ? { start, length: oldText.length } : undefined;
  const afterStart =
    start >= 0 && after.slice(start, start + newText.length) === newText
      ? start
      : after.indexOf(newText);
  const afterMatch =
    isPatch && newText && afterStart >= 0
      ? { start: afterStart, length: newText.length }
      : undefined;

  const meta = actionBadgeMeta(operation.action);

  return (
    <div className={s.operation} data-testid="pending-memory-operation">
      {!hideHead ? (
        <div className={s.operationHead} data-testid="pending-memory-operation-head">
          <Badge tone="neutral">{targetBadgeLabel(operation.target)}</Badge>
          <Badge tone={meta.tone}>{meta.label}</Badge>
          {operation.stale ? <Badge tone="warning">原内容已变更</Badge> : null}
          {!operation.pinned && operation.action !== "add" ? (
            <Badge tone="warning">未锚定</Badge>
          ) : null}
        </div>
      ) : null}
      {showBefore ? (
        <DiffBlock
          tone="remove"
          sign="-"
          label="修改前"
          text={operation.before}
          highlight={beforeMatch}
        />
      ) : null}
      {showAfter ? (
        <DiffBlock
          tone="add"
          sign="+"
          label="修改后"
          text={operation.after}
          highlight={afterMatch}
        />
      ) : null}
    </div>
  );
}

function PendingMemoryItemCard({
  item,
  busyAction,
  disabled,
  onApprove,
  onDiscard,
}: {
  item: MemoryPendingItem;
  busyAction: "approve" | "discard" | null;
  disabled: boolean;
  onApprove: () => void;
  onDiscard: () => void;
}) {
  const meta = actionBadgeMeta(item.action);
  const relativeTime = formatCreatedAt(item.created_at);

  return (
    <article
      className={s.itemCard}
      data-stale={item.stale ? "true" : undefined}
      data-testid={`pending-memory-item-${item.id}`}
    >
      <div className={s.itemMeta}>
        <Badge tone="neutral">{targetBadgeLabel(item.target)}</Badge>
        <Badge tone={meta.tone}>{meta.label}</Badge>
        <span className={s.metaText}>{originLabel(item.origin)}</span>
        {relativeTime ? <span className={s.metaMono}>{relativeTime}</span> : null}
        <span className={s.metaMono}>#{item.id}</span>
        {item.stale ? <Badge tone="warning">原内容已变更</Badge> : null}
        {item.unpinned ? <Badge tone="warning">未锚定</Badge> : null}
      </div>

      {shouldShowItemSummary(item) ? (
        <p className={s.itemSummary} data-testid={`pending-memory-summary-${item.id}`}>
          {item.summary}
        </p>
      ) : null}

      {item.stale ? (
        <p className={s.warnNote} data-testid={`pending-memory-stale-${item.id}`}>
          原记忆条目在这条变更暂存后已被修改，直接批准写入可能会失败；失败时条目会保留在队列中。
        </p>
      ) : null}
      {item.unpinned ? (
        <p className={s.warnNote} data-testid={`pending-memory-unpinned-${item.id}`}>
          该变更未锚定到具体原条目，批准前请仔细核对下方内容差异。
        </p>
      ) : null}

      {item.operations.length > 0 ? (
        <div className={s.operations}>
          {item.operations.map((op, index) => (
            <OperationDiffView
              key={`${item.id}-op-${index}`}
              operation={op}
              hideHead={shouldHideOperationHead(item, op)}
            />
          ))}
        </div>
      ) : (
        <p className={s.warnNote}>该条待审记录缺少结构化 Diff 预览，可直接丢弃以清理队列。</p>
      )}

      <div className={s.itemActions}>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          loading={busyAction === "discard"}
          onClick={onDiscard}
        >
          <ChatDeleteIcon size={12} aria-hidden="true" />
          丢弃
        </Button>
        <Button
          type="button"
          variant="solid"
          tone="accent"
          size="sm"
          disabled={disabled}
          loading={busyAction === "approve"}
          onClick={onApprove}
        >
          <CtrlCheckIcon size={12} aria-hidden="true" />
          批准写入
        </Button>
      </div>
    </article>
  );
}

export interface PendingMemoryDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  profile?: string | null;
}

export function PendingMemoryDialog({
  open,
  onOpenChange,
  profile,
}: PendingMemoryDialogProps) {
  const pendingQuery = useMemoryPending({ profile, enabled: open });
  const approveMutation = useApprovePendingMemory(profile);
  const discardMutation = useDiscardPendingMemory(profile);
  const [busyTarget, setBusyTarget] = useState<{ id: string; kind: "approve" | "discard" } | null>(null);
  const [feedback, setFeedback] = useState<ActionFeedback | null>(null);

  useEffect(() => {
    if (!open) {
      setFeedback(null);
      setBusyTarget(null);
    }
  }, [open]);

  const data = pendingQuery.data;
  const items = data?.items ?? [];
  const supported = data?.supported ?? true;
  const anyBusy = busyTarget !== null;

  const runAction = async (kind: "approve" | "discard", pendingId: string, snapshotIds?: string[]) => {
    if (anyBusy) return;
    setBusyTarget({ id: pendingId, kind });
    setFeedback(null);
    try {
      const result =
        kind === "approve"
          ? await approveMutation.mutateAsync({ pendingId, ids: snapshotIds, profile })
          : await discardMutation.mutateAsync({ pendingId, ids: snapshotIds, profile });
      setFeedback(feedbackFromAction(kind, result));
    } catch (error) {
      setFeedback({
        tone: "err",
        headline: errorText(
          error,
          kind === "approve" ? "批准写入记忆失败，请重试。" : "丢弃待审记忆失败，请重试。",
        ),
        failed: [],
        warnings: [],
      });
    } finally {
      setBusyTarget(null);
    }
  };

  const snapshotIds = items.map((item) => item.id);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content className={s.dialog} aria-describedby="pending-memory-desc">
          <div className={s.header}>
            <div className={s.headerMain}>
              <div className={s.titleRow}>
                <AiMemoryIcon size={16} aria-hidden="true" />
                <Dialog.Title className={s.title}>待审记忆变更</Dialog.Title>
                {supported && items.length > 0 ? (
                  <Badge tone="warning">{items.length} 条待审</Badge>
                ) : null}
              </div>
              <Dialog.Description id="pending-memory-desc" className={s.description}>
                审查即将写入 MEMORY.md / USER.md 的记忆 Diff；批准后立即生效，丢弃不会污染记忆文件。
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button type="button" className={s.closeBtn} aria-label="关闭待审记忆弹窗">
                <CtrlCloseIcon size={16} aria-hidden="true" />
              </button>
            </Dialog.Close>
          </div>

          {feedback ? (
            <div
              className={s.feedbackBox}
              data-tone={feedback.tone}
              role={feedback.tone === "err" ? "alert" : "status"}
              data-testid="pending-memory-feedback"
            >
              <div>{feedback.headline}</div>
              {feedback.failed.length > 0 ? (
                <ul className={s.feedbackList} data-testid="pending-memory-failed-list">
                  {feedback.failed.map((entry) => (
                    <li key={entry.id}>
                      <span className={s.feedbackCode}>#{entry.id}</span>：{entry.error}
                    </li>
                  ))}
                </ul>
              ) : null}
              {feedback.warnings.length > 0 ? (
                <ul className={s.feedbackList} data-testid="pending-memory-warnings-list">
                  {feedback.warnings.map((warning, idx) => (
                    <li key={idx}>{warning}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          {supported && items.length > 0 ? (
            <div className={s.batchBar}>
              <span className={s.batchInfo}>
                当前列表快照共 {items.length} 条（批量操作仅作用于已展示条目，不会误批新到达的记忆）
              </span>
              <div className={s.batchActions}>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={anyBusy}
                  loading={busyTarget?.id === "all" && busyTarget.kind === "discard"}
                  onClick={() => void runAction("discard", "all", snapshotIds)}
                >
                  全部丢弃
                </Button>
                <Button
                  type="button"
                  variant="solid"
                  tone="accent"
                  size="sm"
                  disabled={anyBusy}
                  loading={busyTarget?.id === "all" && busyTarget.kind === "approve"}
                  onClick={() => void runAction("approve", "all", snapshotIds)}
                >
                  全部批准（当前 {items.length} 条）
                </Button>
              </div>
            </div>
          ) : null}

          <div className={s.body}>
            {pendingQuery.isLoading ? (
              <LoadingState variant="block" label="正在读取待审记忆…" />
            ) : pendingQuery.isError ? (
              <div className={s.feedbackBox} data-tone="err" role="alert">
                <div>读取待审记忆失败：{errorText(pendingQuery.error, "请检查内核连接后重试。")}</div>
              </div>
            ) : !supported ? (
              <div className={s.emptyState} data-testid="pending-memory-unsupported">
                <AiMemoryIcon size={20} aria-hidden="true" />
                <span>当前内核版本暂不支持记忆写入审批（/memory pending），已自动隐藏审批队列。</span>
              </div>
            ) : items.length === 0 ? (
              <div className={s.emptyState} data-testid="pending-memory-empty">
                <AiMemoryIcon size={20} aria-hidden="true" />
                <span>当前没有待审批的记忆变更。</span>
              </div>
            ) : (
              items.map((item) => (
                <PendingMemoryItemCard
                  key={item.id}
                  item={item}
                  disabled={anyBusy}
                  busyAction={busyTarget?.id === item.id ? busyTarget.kind : null}
                  onApprove={() => void runAction("approve", item.id)}
                  onDiscard={() => void runAction("discard", item.id)}
                />
              ))
            )}
          </div>

          <div className={s.footer}>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pendingQuery.isFetching || anyBusy}
              onClick={() => void pendingQuery.refetch()}
            >
              <ImRefreshIcon size={12} aria-hidden="true" />
              刷新列表
            </Button>
            <Dialog.Close asChild>
              <Button type="button" variant="outline" size="sm">
                关闭
              </Button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Globally mounted host so /memory pending and memory page share one dialog instance. */
export function PendingMemoryDialogHost() {
  const state = useAtomValue(pendingMemoryDialogAtom);
  const close = useSetAtom(closePendingMemoryDialogAtom);

  if (!state.open) return null;

  return (
    <PendingMemoryDialog
      open
      profile={state.profile}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    />
  );
}

export function PendingMemoryBanner({
  pendingCount,
  onOpen,
}: {
  pendingCount: number;
  onOpen: () => void;
}) {
  if (pendingCount <= 0) return null;
  return (
    <div className={s.banner} role="status" data-testid="pending-memory-banner">
      <div className={s.bannerText}>
        <SysWarnIcon size={16} className={s.bannerIcon} aria-hidden="true" />
        <div className={s.bannerCopy}>
          <strong>有 {pendingCount} 条记忆变更等待审批</strong>
          <span>先查看逐条 Diff 差异，再决定批准写入 MEMORY.md / USER.md 或丢弃。</span>
        </div>
      </div>
      <Button type="button" variant="solid" tone="accent" size="sm" onClick={onOpen}>
        待审记忆 ({pendingCount})
      </Button>
    </div>
  );
}
