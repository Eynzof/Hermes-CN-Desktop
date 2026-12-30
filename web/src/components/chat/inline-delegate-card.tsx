import { useEffect, useMemo, useState } from "react";
import { atom, useAtomValue } from "jotai";
import { ChatSubsessionIcon, CtrlChevronRightIcon } from "@hermes/icons";
import {
  subagentHydratedScopeKey,
  subagentHydratedScopesAtom,
} from "@/hooks/use-subagent-hydration";
import {
  subagentsBySessionAtom,
  subagentsForProfile,
  type SubagentProgress,
} from "@/stores/subagents";
import type { ChatToolItem } from "./chat-types";
import { buildInlineDelegateBatch, type InlineDelegateRow } from "./inline-delegate-join";
import { SubagentStatusIcon } from "./subagent-card-parts";
import { useSubagentChat } from "./subagent-panel";
import { formatSubagentDuration, formatSubagentModelName } from "./subagent-trace-format";
import { useTimelineSubagentSlot } from "./timeline-subagent-slot";
import s from "./inline-delegate-card.module.css";

const EMPTY_SUBAGENTS: readonly SubagentProgress[] = [];
const EMPTY_SUBAGENTS_ATOM = atom<readonly SubagentProgress[]>(EMPTY_SUBAGENTS);
const UNDEFINED_BOOL_ATOM = atom<boolean | undefined>(undefined);

export interface InlineDelegateCardProps {
  tool: ChatToolItem;
  /** Optional explicit live subagents (defaults to slot/store scoped lookup). */
  liveSubagents?: readonly SubagentProgress[];
  /** Optional explicit session ID for direct store lookup when rendered outside DetailRoute. */
  sessionId?: string;
  /** Explicit profile scope for strict multi-profile isolation. */
  ownerProfile?: string | null;
  /** Explicit override for whether initial `subagent.list` hydration has settled. */
  hydrated?: boolean;
  /** Optional direct drill-down opener override (defaults to SubagentChatContext). */
  onOpenSubagentDetail?: (subagentId: string, fallback?: SubagentProgress) => void;
}

function formatRowElapsed(row: InlineDelegateRow, now: number): string {
  const isRunning = row.status === "running" || row.status === "queued";
  const seconds =
    typeof row.durationSeconds === "number"
      ? Math.max(0, Math.round(row.durationSeconds))
      : isRunning
        ? Math.max(0, Math.round((now - row.startedAt) / 1000))
        : undefined;
  return formatSubagentDuration(seconds) || (isRunning ? "0s" : "");
}

/**
 * Layer 1: Inline Multi-Subagent Live Card rendered directly inside the message stream
 * for `delegate_task` tool calls (zero-jump overview + 1-click jump to Layer 3 drill-down).
 */
export function InlineDelegateCard({
  tool,
  liveSubagents,
  sessionId,
  ownerProfile,
  hydrated,
  onOpenSubagentDetail,
}: InlineDelegateCardProps) {
  const subagentChat = useSubagentChat();
  const slot = useTimelineSubagentSlot();
  const [completedOpen, setCompletedOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const isActive = slot ? slot.active : true;
  const effectiveProfile =
    ownerProfile !== undefined
      ? ownerProfile
      : (slot?.ownerProfile ?? subagentChat?.ownerProfile);
  const effectiveSessionId = sessionId ?? slot?.sessionId ?? subagentChat?.sessionId;

  // Avoid global `subagentsBySessionAtom` subscription when scoped subagents are provided,
  // and slice strictly to this slot's session ID so other sessions never wake Keep-Alive panes.
  const hasExplicitLive = liveSubagents !== undefined || subagentChat?.subagents !== undefined;
  const scopedLiveAtom = useMemo(() => {
    if (hasExplicitLive || !effectiveSessionId) return EMPTY_SUBAGENTS_ATOM;
    return atom((get) => get(subagentsBySessionAtom)[effectiveSessionId] ?? EMPTY_SUBAGENTS);
  }, [effectiveSessionId, hasExplicitLive]);
  const storeSubagents = useAtomValue(scopedLiveAtom);

  const hydrationKey = subagentHydratedScopeKey(effectiveSessionId, effectiveProfile);
  const scopedHydratedAtom = useMemo(() => {
    if (hydrated !== undefined || !hydrationKey) return UNDEFINED_BOOL_ATOM;
    return atom<boolean | undefined>((get) => {
      const map = get(subagentHydratedScopesAtom);
      return hydrationKey in map ? Boolean(map[hydrationKey]) : undefined;
    });
  }, [hydrated, hydrationKey]);
  const storeHydrated = useAtomValue(scopedHydratedAtom);
  const effectiveHydrated =
    hydrated ?? storeHydrated ?? (isActive ? subagentChat?.hydrated : undefined);

  const resolvedLive = useMemo<readonly SubagentProgress[]>(() => {
    if (liveSubagents !== undefined) {
      return effectiveProfile !== undefined
        ? subagentsForProfile(liveSubagents, effectiveProfile)
        : liveSubagents;
    }
    if (subagentChat?.subagents !== undefined) {
      return effectiveProfile !== undefined
        ? subagentsForProfile(subagentChat.subagents, effectiveProfile)
        : subagentChat.subagents;
    }
    if (!effectiveSessionId) return EMPTY_SUBAGENTS;
    return effectiveProfile !== undefined
      ? subagentsForProfile(storeSubagents, effectiveProfile)
      : storeSubagents;
  }, [
    effectiveProfile,
    effectiveSessionId,
    liveSubagents,
    storeSubagents,
    subagentChat?.subagents,
  ]);

  const batch = useMemo(
    () =>
      buildInlineDelegateBatch(tool, resolvedLive, effectiveProfile, {
        hydrated: effectiveHydrated,
        now,
      }),
    [effectiveHydrated, effectiveProfile, now, resolvedLive, tool],
  );

  // Suspend the 1s elapsed timer when hidden inside a Keep-Alive TimelinePool slot.
  useEffect(() => {
    if (!isActive || batch.runningCount <= 0) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [batch.runningCount, isActive]);

  const summaryBits = [
    batch.failedCount > 0 ? `${batch.failedCount} 异常` : "",
    batch.runningCount > 0 ? `${batch.runningCount} 运行中` : "",
    batch.completedCount > 0 ? `${batch.completedCount} 已完成` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const hasActiveOrErr = batch.activeOrErr.length > 0;
  const hasFoldableCompleted = hasActiveOrErr && batch.completed.length > 0;
  const visibleRows =
    hasFoldableCompleted && !completedOpen ? batch.activeOrErr : batch.rows;

  const detailOpener = onOpenSubagentDetail ?? subagentChat?.openSubagentDetail;
  const canFallbackToPanel = !detailOpener && Boolean(subagentChat?.openSubagentPanel);

  const handleOpenRow = (row: InlineDelegateRow) => {
    if (row.subagentId && detailOpener) {
      detailOpener(row.subagentId, row.live ?? row.fallbackProgress);
      return;
    }
    if (canFallbackToPanel) {
      subagentChat?.openSubagentPanel?.();
    }
  };

  return (
    <section
      className={s.card}
      data-testid="inline-delegate-card"
      data-delegation-id={batch.delegationId}
      aria-label={`子会话委派（${batch.rows.length}）`}
    >
      <header className={s.head}>
        <div className={s.headLeft}>
          <span className={s.iconWrap} aria-hidden="true">
            <ChatSubsessionIcon size={16} />
          </span>
          <span className={s.headTitle}>{`子会话委派（${batch.rows.length}）`}</span>
          {summaryBits ? (
            <span className={s.headCounts} data-testid="inline-delegate-counts">
              {summaryBits}
            </span>
          ) : null}
        </div>
        {batch.hasFork ? (
          <div className={s.headRight}>
            <span className={s.forkPill}>含父前缀 Fork 共享缓存</span>
          </div>
        ) : null}
      </header>

      <div className={s.rows}>
        {visibleRows.map((row) => {
          const shortModel = formatSubagentModelName(row.model);
          const elapsed = formatRowElapsed(row, now);
          const clickable = row.canOpenDetail
            ? Boolean(detailOpener || subagentChat?.openSubagentPanel)
            : canFallbackToPanel;

          const body = (
            <>
              <span className={s.rowStatus}>
                <SubagentStatusIcon status={row.status} />
              </span>
              <span className={s.rowBody}>
                <span className={s.rowTop}>
                  <span className={s.goal} title={row.goal}>
                    {row.goal}
                  </span>
                  {shortModel ? (
                    <span className={s.modelChip} title={row.model}>
                      {shortModel}
                    </span>
                  ) : null}
                  {row.mode === "fork" ? <span className={s.forkPill}>Fork</span> : null}
                </span>
                <span
                  className={s.activity}
                  data-error={row.isError ? "true" : undefined}
                  title={row.activity}
                >
                  {row.activity}
                </span>
              </span>
              <span className={s.rowRight}>
                {elapsed ? <span className={s.elapsed}>{elapsed}</span> : null}
                {clickable ? (
                  <CtrlChevronRightIcon className={s.chevron} size={12} aria-hidden="true" />
                ) : null}
              </span>
            </>
          );

          if (!clickable) {
            return (
              <div
                key={row.key}
                className={s.rowStatic}
                data-testid="inline-delegate-row"
                data-subagent-id={row.subagentId}
                data-status={row.status}
              >
                {body}
              </div>
            );
          }

          return (
            <button
              key={row.key}
              type="button"
              className={s.row}
              data-testid="inline-delegate-row"
              data-subagent-id={row.subagentId}
              data-status={row.status}
              onClick={() => handleOpenRow(row)}
            >
              {body}
            </button>
          );
        })}
      </div>

      {hasFoldableCompleted ? (
        <button
          type="button"
          className={s.foldBtn}
          data-testid="inline-delegate-completed-toggle"
          aria-expanded={completedOpen}
          onClick={() => setCompletedOpen((prev) => !prev)}
        >
          <span>
            {completedOpen
              ? "收起已完成子任务"
              : `展开已完成子任务（${batch.completed.length}）`}
          </span>
          <span aria-hidden="true">{completedOpen ? "▴" : "▾"}</span>
        </button>
      ) : null}
    </section>
  );
}
