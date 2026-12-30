import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import { AiGitReviewIcon, CtrlArrowRightIcon } from "@hermes/icons";
import { runtime, type ReviewFile, type ReviewScope } from "@/lib/runtime";
import { ReviewChatContext } from "@/hooks/use-detail-review";
import { reviewRefreshRevisionAtom } from "@/stores/review-rail";
import s from "./turn-changes-card.module.css";

export interface TurnChangesCardProps {
  files: readonly ReviewFile[];
  onOpenReview: (opts?: { scope?: ReviewScope; filePath?: string | null }) => void;
}

/**
 * Single-line compact summary card rendered at the bottom of the latest
 * completed turn when Git changes were detected in the workspace.
 */
export function TurnChangesCard({ files, onOpenReview }: TurnChangesCardProps) {
  const stats = useMemo(
    () =>
      files.reduce(
        (acc, file) => ({
          added: acc.added + file.added,
          removed: acc.removed + file.removed,
        }),
        { added: 0, removed: 0 },
      ),
    [files],
  );

  if (files.length === 0) return null;

  return (
    <div className={s.card} data-testid="turn-changes-card" data-find-ignore="true">
      <div className={s.summary}>
        <span className={s.icon} aria-hidden="true">
          <AiGitReviewIcon size={16} />
        </span>
        <span className={s.text}>本轮修改了 {files.length} 个文件</span>
        {stats.added > 0 || stats.removed > 0 ? (
          <span className={s.stats} aria-label={`新增 ${stats.added} 行，删除 ${stats.removed} 行`}>
            {stats.added > 0 ? <span className={s.statAdd}>+{stats.added}</span> : null}
            {stats.removed > 0 ? <span className={s.statDel}>−{stats.removed}</span> : null}
          </span>
        ) : null}
      </div>
      <button
        type="button"
        className={s.openBtn}
        data-testid="turn-changes-open-btn"
        onClick={() => onOpenReview({ scope: "lastTurn" })}
      >
        <span>查看改动</span>
        <CtrlArrowRightIcon size={12} aria-hidden="true" />
      </button>
    </div>
  );
}

/**
 * Self-contained slot mounted inside the latest completed assistant message.
 * Reads `ReviewChatContext` so `message-timeline.tsx` and `detail.tsx` stay
 * well under their architecture ratchet caps.
 */
export function LatestTurnChangesSlot({ sessionId }: { sessionId?: string }) {
  const ctx = useContext(ReviewChatContext);
  const globalRevision = useAtomValue(reviewRefreshRevisionAtom);
  const [files, setFiles] = useState<ReviewFile[]>([]);
  const seqRef = useRef(0);

  const cwd = ctx?.workspaceRoot?.trim() ?? "";
  const baseRef = ctx?.baseRef ?? null;
  const busy = ctx?.busy ?? true;
  const refreshTrigger = ctx?.refreshTrigger ?? 0;
  const sessionMatches =
    !sessionId ||
    !ctx ||
    ctx.sessionIds.length === 0 ||
    ctx.sessionIds.includes(sessionId);

  useEffect(() => {
    const seq = (seqRef.current += 1);
    const bridge = typeof window !== "undefined" ? window.hermesDesktop?.git?.review : undefined;
    if (!ctx || !sessionMatches || !cwd || !baseRef || busy || !bridge || runtime.isRemote()) {
      setFiles([]);
      return;
    }

    let cancelled = false;
    void bridge
      .list({ repoPath: cwd, scope: "lastTurn", baseRef })
      .then((res) => {
        if (cancelled || seq !== seqRef.current) return;
        setFiles(res.isRepo ? res.files : []);
      })
      .catch(() => {
        if (cancelled || seq !== seqRef.current) return;
        setFiles([]);
      });
    return () => {
      cancelled = true;
    };
  }, [baseRef, busy, ctx, cwd, globalRevision, refreshTrigger, sessionMatches]);

  if (!ctx || !sessionMatches || busy || files.length === 0) return null;
  return <TurnChangesCard files={files} onOpenReview={ctx.onOpenReview} />;
}
