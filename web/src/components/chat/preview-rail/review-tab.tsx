import { useEffect, useRef } from "react";
import { useAtomValue } from "jotai";
import {
  AiGitBranchIcon,
  AiGitReviewIcon,
  CtrlCheckIcon,
  CtrlCloseIcon,
  ImRefreshIcon,
} from "@hermes/icons";
import { LoadingIndicator, LoadingState } from "@hermes/shared-ui";
import type { ReviewScope } from "@/lib/runtime";
import { useOptionalConfirm } from "@/lib/use-confirm";
import { useReview } from "@/hooks/use-review";
import { reviewRailFocusRequestAtom } from "@/stores/review-rail";
import { ReviewFileList } from "./review-file-list";
import { ReviewDiffView } from "./review-diff-view";
import { ReviewShipBar } from "./review-ship-bar";
import { ReviewNonGitEmpty } from "./review-non-git-empty";
import s from "./review-tab.module.css";

export interface ReviewTabProps {
  /** Active conversation id (matches focus requests from TurnChangesCard). */
  sessionId?: string;
  /** Session workspace root — the repo the pane reads as source of truth. */
  workspaceRoot: string;
  /** Whether the review tab is the active rail panel (gates auto-refresh). */
  active: boolean;
  /** Turn baseline commit SHA for `lastTurn` scope. */
  baseRef?: string | null;
  /** Incrementing trigger bumped when a conversation turn completes. */
  refreshTrigger?: number;
  /** Opens the session file checkpoints drawer (non-Git graceful fallback). */
  onOpenCheckpoints?: () => void;
  /** Fills the chat composer with a CI failure fix prompt. */
  onAskAgentFix?: (prompt: string) => void;
}

const SCOPE_OPTIONS: Array<{ key: ReviewScope; label: string }> = [
  { key: "lastTurn", label: "本轮改动" },
  { key: "uncommitted", label: "未提交" },
  { key: "branch", label: "整条分支" },
];

export function ReviewTab({
  sessionId,
  workspaceRoot,
  active,
  baseRef = null,
  refreshTrigger = 0,
  onOpenCheckpoints,
  onAskAgentFix,
}: ReviewTabProps) {
  const confirmApi = useOptionalConfirm();
  const focusRequest = useAtomValue(reviewRailFocusRequestAtom);
  const matchingInitialFocus =
    focusRequest && (!sessionId || focusRequest.sessionId === sessionId) ? focusRequest : null;
  const initialScope: ReviewScope = matchingInitialFocus
    ? matchingInitialFocus.scope === "lastTurn" && !baseRef
      ? "uncommitted"
      : matchingInitialFocus.scope
    : "uncommitted";
  const review = useReview(workspaceRoot, active, { initialScope, baseRef, refreshTrigger });
  const lastHandledNonceRef = useRef(0);

  // Honor jump requests from the turn-end summary card ("查看改动").
  useEffect(() => {
    if (!active || !focusRequest) return;
    if (sessionId && focusRequest.sessionId !== sessionId) return;
    if (focusRequest.nonce === lastHandledNonceRef.current) return;
    lastHandledNonceRef.current = focusRequest.nonce;

    const targetScope: ReviewScope =
      focusRequest.scope === "lastTurn" && !baseRef ? "uncommitted" : focusRequest.scope;
    review.setScope(targetScope, focusRequest.filePath ?? null);
  }, [active, baseRef, focusRequest, review, sessionId]);

  const handleRevertFile = async (filePath: string) => {
    const ok = confirmApi
      ? await confirmApi.confirm({
          title: "还原文件",
          body: `确定还原 ${filePath} 的本地改动吗？丢弃后无法恢复。`,
          confirmLabel: "还原",
          cancelLabel: "取消",
          danger: true,
        })
      : true;
    if (!ok) return;
    await review.revert(filePath);
  };

  const handleRevertAll = async () => {
    const ok = confirmApi
      ? await confirmApi.confirm({
          title: "还原全部改动",
          body: "当前目录内所有未提交改动将被丢弃且无法恢复，确定继续吗？",
          confirmLabel: "还原全部",
          cancelLabel: "取消",
          danger: true,
        })
      : true;
    if (!ok) return;
    await review.revertAll();
  };

  if (!workspaceRoot.trim()) {
    return (
      <div className={s.centerState} data-testid="review-no-workspace">
        <div className={s.stateIcon} aria-hidden="true">
          <AiGitReviewIcon size={20} />
        </div>
        <h3 className={s.stateTitle}>尚未设置工作区</h3>
        <p className={s.stateDesc}>为当前对话选择本地文件夹后，即可查看文件改动。</p>
      </div>
    );
  }

  if (!review.hasBridge) {
    return (
      <div className={s.centerState} data-testid="review-no-bridge">
        <div className={s.stateIcon} aria-hidden="true">
          <AiGitReviewIcon size={20} />
        </div>
        <h3 className={s.stateTitle}>请在桌面端查看改动</h3>
        <p className={s.stateDesc}>本地 Git 对比与提交功能仅在桌面客户端可用。</p>
      </div>
    );
  }

  if (!review.isRepo && !review.loading) {
    return <ReviewNonGitEmpty onOpenCheckpoints={onOpenCheckpoints} />;
  }

  const hasFiles = review.files.length > 0;
  const dirtyFiles = review.files.filter((file) => Boolean(file.hasStaged || file.hasUnstaged));
  const hasDirtyFiles = dirtyFiles.length > 0;
  const hasUncommittedToCommit = review.scope !== "branch" && hasDirtyFiles;
  const lastCommit = review.shipInfo.lastCommitSummary;
  const aheadCount = review.shipInfo.aheadCount ?? 0;
  const hasBranchShip = Boolean(
    review.shipInfo.branch && (review.shipInfo.ghReady || review.shipInfo.ghError),
  );
  const hasShipSurface = hasBranchShip || aheadCount > 0 || Boolean(review.shipInfo.pr);

  return (
    <div className={s.layout} data-testid="preview-rail-review-tab" data-tour="git-review-panel">
      <div className={s.topBar}>
        <div className={s.scopeGroup} role="tablist" aria-label="改动范围">
          {SCOPE_OPTIONS.map((opt) => {
            const disabled = opt.key === "lastTurn" && !baseRef;
            return (
              <button
                key={opt.key}
                type="button"
                role="tab"
                aria-selected={review.scope === opt.key}
                className={s.scopeBtn}
                data-active={review.scope === opt.key ? "true" : undefined}
                disabled={disabled}
                title={disabled ? "当前暂无本轮基准提交" : undefined}
                onClick={() => review.setScope(opt.key)}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        <div className={s.topMeta}>
          {review.shipInfo.branch || (!review.loading && review.shipInfo.lastCommitSummary) ? (
            <span
              className={s.branchPill}
              title={review.shipInfo.branch ?? "分离 HEAD"}
              data-testid="review-branch-pill"
            >
              <AiGitBranchIcon size={12} aria-hidden="true" />
              <span className={s.branchName}>{review.shipInfo.branch ?? "分离 HEAD"}</span>
            </span>
          ) : null}
          <button
            type="button"
            className={s.iconBtn}
            onClick={review.refresh}
            title="刷新改动列表"
            aria-label="刷新改动列表"
          >
            {review.loading ? (
              <LoadingIndicator size="xs" />
            ) : (
              <ImRefreshIcon size={12} aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {review.actionError ? (
        <div className={s.banner} data-tone="error" role="alert" data-testid="review-error-banner">
          <div className={s.bannerBody}>
            <span>{review.actionError}</span>
          </div>
          <button
            type="button"
            className={s.bannerClose}
            onClick={review.dismissError}
            aria-label="关闭错误提示"
          >
            <CtrlCloseIcon size={12} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {review.actionFeedback ? (
        <div
          className={s.banner}
          data-tone={review.actionFeedback.tone}
          role="status"
          data-testid="review-feedback-banner"
        >
          <div className={s.bannerBody}>
            <span>{review.actionFeedback.text}</span>
            {review.actionFeedback.items && review.actionFeedback.items.length > 0 ? (
              <div className={s.chipRow}>
                {review.actionFeedback.items.map((item) => (
                  <span key={item} className={s.sensitiveChip}>
                    {item}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
          <button
            type="button"
            className={s.bannerClose}
            onClick={review.dismissFeedback}
            aria-label="关闭提示"
          >
            <CtrlCloseIcon size={12} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {hasFiles ? (
        <>
          <ReviewFileList
            files={review.files}
            selectedPath={review.selectedPath}
            treeMode={review.treeMode}
            allowRevert={review.scope !== "branch"}
            canRevertAll={hasUncommittedToCommit}
            onSelect={review.selectFile}
            onRevert={(path) => void handleRevertFile(path)}
            onRevertAll={() => void handleRevertAll()}
            onToggleTreeMode={() =>
              review.setTreeMode(review.treeMode === "tree" ? "list" : "tree")
            }
          />
          {review.selectedFile ? (
            <ReviewDiffView
              file={review.selectedFile}
              diffPreview={review.diffPreview}
              loading={review.diffLoading}
              diffMode={review.diffMode}
              diffFullLoaded={review.diffFullLoaded}
              onChangeDiffMode={review.setDiffMode}
              onLoadFullDiff={() => void review.loadFullDiff()}
            />
          ) : (
            <div className={s.centerState}>
              <p className={s.stateDesc}>点击上方文件查看代码差异。</p>
            </div>
          )}
        </>
      ) : review.loading ? (
        <div className={s.centerState}>
          <LoadingState variant="block" label="正在读取改动…" />
        </div>
      ) : (
        <div className={s.centerState} data-testid="review-clean-state">
          <div className={s.stateIcon} data-tone="ok" aria-hidden="true">
            <CtrlCheckIcon size={20} />
          </div>
          <h3 className={s.stateTitle}>
            {review.scope === "branch"
              ? "当前分支暂无差异"
              : review.scope === "lastTurn"
                ? "本轮未产生新改动"
                : "当前工作区很干净"}
          </h3>
          <p className={s.stateDesc}>
            {hasShipSurface
              ? "下方保留推送、PR 与检查状态；也可切到「整条分支」回看提交内容。"
              : "文件修改后会自动出现在这里。"}
          </p>
          {lastCommit ? (
            <div className={s.lastCommitCard} data-testid="review-last-commit-card">
              <div className={s.lastCommitTop}>
                <span>最近提交</span>
                <span className={s.commitSha}>
                  {lastCommit.sha.slice(0, 7)} · {lastCommit.relativeTime}
                </span>
              </div>
              <div className={s.lastCommitMsg}>{lastCommit.message}</div>
            </div>
          ) : null}
          {review.scope !== "branch" && (aheadCount > 0 || review.shipInfo.pr) ? (
            <button
              type="button"
              className={s.secondaryBtn}
              onClick={() => review.setScope("branch")}
            >
              查看整条分支改动
            </button>
          ) : null}
        </div>
      )}

      <ReviewShipBar
        hasChangesToCommit={hasUncommittedToCommit}
        files={dirtyFiles}
        sensitiveFiles={review.sensitiveFiles}
        shipInfo={review.shipInfo}
        busy={review.shipBusy}
        generatingCommitMsg={review.generatingCommitMsg}
        message={review.commitMessage}
        commitDefault={review.commitDefault}
        onMessageChange={review.setCommitMessage}
        onGenerateCommitMsg={() => {
          void review.generateCommitMessage().then((suggested) => {
            if (suggested) review.setCommitMessage(suggested);
          });
        }}
        onCommit={(action) => {
          void review.commit(review.commitMessage, action === "commitPush");
        }}
        onSetCommitDefault={review.setCommitDefault}
        onPush={() => void review.push()}
        onPr={() => void review.createOrOpenPr()}
        onAskAgentFix={onAskAgentFix}
      />
    </div>
  );
}
