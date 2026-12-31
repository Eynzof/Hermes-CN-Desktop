import { getShortcutHint } from "@/lib/shortcut-registry";
import { matchesAction } from "@/lib/keymap";
import { isImeComposingKeyboardEvent } from "@/lib/shortcut-keys";
import { useState } from "react";
import {
  AiGitBranchIcon,
  AiGitReviewIcon,
  AiTurboIcon,
  CtrlChevronDownIcon,
  CtrlChevronRightIcon,
  NavExternalIcon,
  SysShieldAlertIcon,
} from "@hermes/icons";
import { LoadingIndicator, Select } from "@hermes/shared-ui";
import { type ReviewFile, type ReviewShipInfo } from "@/lib/runtime";
import type { CommitAction } from "@/hooks/use-review";
import s from "./review-ship-bar.module.css";

interface ReviewShipBarProps {
  hasChangesToCommit: boolean;
  files?: readonly ReviewFile[];
  sensitiveFiles: readonly string[];
  shipInfo: ReviewShipInfo;
  busy: boolean;
  generatingCommitMsg: boolean;
  message: string;
  commitDefault: CommitAction;
  onMessageChange: (value: string) => void;
  onGenerateCommitMsg: () => void;
  onCommit: (action: CommitAction) => void;
  onSetCommitDefault: (action: CommitAction) => void;
  onPush: () => void;
  onPr: () => void;
  onAskAgentFix?: (prompt: string) => void;
}

export function buildCiFixPrompt(shipInfo: ReviewShipInfo): string {
  const ci = shipInfo.ciChecks;
  const scopeParts: string[] = [];
  if (shipInfo.branch) scopeParts.push(`分支 ${shipInfo.branch}`);
  if (shipInfo.pr?.number) scopeParts.push(`PR #${shipInfo.pr.number}`);
  const header =
    scopeParts.length > 0
      ? `请排查并修复以下失败的 CI 检查（${scopeParts.join("，")}）：`
      : "请排查并修复以下失败的 CI 检查：";

  const items = (ci?.failedItems ?? []).map((item) =>
    item.detail && item.detail !== item.name
      ? `- ${item.name}：${item.detail}`
      : `- ${item.name}`,
  );
  const body = items.length > 0 ? `\n${items.join("\n")}` : "";
  return `${header}${body}\n修复完成后请运行相关测试确认通过。`;
}

interface SensitiveBannerModel {
  tone: "danger" | "info" | "warning";
  role: "alert" | "status";
  text: string;
  subtext?: string;
  chips: string[];
}

function resolveSensitiveBanner(
  files: readonly ReviewFile[] | undefined,
  sensitiveFiles: readonly string[],
): SensitiveBannerModel | null {
  const sensitiveSet = new Set(sensitiveFiles);
  const dirtyFiles = (files ?? []).filter((f) => Boolean(f.hasStaged || f.hasUnstaged));
  const isSensitive = (f: ReviewFile) => Boolean(f.sensitive || sensitiveSet.has(f.path));

  if (dirtyFiles.length === 0) {
    if (sensitiveFiles.length === 0) return null;
    return {
      tone: "warning",
      role: "status",
      text: `检测到 ${sensitiveFiles.length} 个敏感文件，提交时将自动跳过`,
      chips: [...sensitiveFiles],
    };
  }

  const anyStaged = dirtyFiles.some((f) => Boolean(f.hasStaged));
  const stagedSensitive = dirtyFiles.filter((f) => isSensitive(f) && Boolean(f.hasStaged)).map((f) => f.path);
  const unstagedSensitive = dirtyFiles.filter((f) => isSensitive(f) && !f.hasStaged).map((f) => f.path);

  if (stagedSensitive.length > 0) {
    return {
      tone: "danger",
      role: "alert",
      text: `以下 ${stagedSensitive.length} 个敏感文件已在暂存区，本次提交会包含它们，请确认或先取消暂存`,
      subtext:
        unstagedSensitive.length > 0
          ? `另有 ${unstagedSensitive.length} 个未暂存敏感文件不会被本次提交包含`
          : undefined,
      chips: stagedSensitive,
    };
  }

  if (anyStaged && unstagedSensitive.length > 0) {
    return {
      tone: "info",
      role: "status",
      text: `本次仅提交暂存区内容，以下 ${unstagedSensitive.length} 个未暂存敏感文件不会被提交`,
      chips: unstagedSensitive,
    };
  }

  if (!anyStaged && unstagedSensitive.length > 0) {
    const allSensitive = dirtyFiles.every(isSensitive);
    return {
      tone: "warning",
      role: "status",
      text: allSensitive
        ? `当前改动均为敏感文件（${unstagedSensitive.length} 个），不会自动暂存提交，请检查后手动暂存`
        : `检测到 ${unstagedSensitive.length} 个敏感文件，提交时将自动跳过`,
      chips: unstagedSensitive,
    };
  }

  return null;
}

export function ReviewShipBar({
  hasChangesToCommit,
  files,
  sensitiveFiles,
  shipInfo,
  busy,
  generatingCommitMsg,
  message,
  commitDefault,
  onMessageChange,
  onGenerateCommitMsg,
  onCommit,
  onSetCommitDefault,
  onPush,
  onPr,
  onAskAgentFix,
}: ReviewShipBarProps) {
  const [ciExpanded, setCiExpanded] = useState(true);
  const aheadCount = shipInfo.aheadCount ?? 0;
  const hasPr = Boolean(shipInfo.pr?.url);
  const prNumber = shipInfo.pr?.number;
  const ci = shipInfo.ciChecks;
  const showCi = Boolean(ci && ci.status !== "none");
  const sensitiveBanner = hasChangesToCommit ? resolveSensitiveBanner(files, sensitiveFiles) : null;
  const hasBranchShip = Boolean(shipInfo.branch && (shipInfo.ghReady || shipInfo.ghError));
  const showCleanShip = !hasChangesToCommit && (hasBranchShip || aheadCount > 0 || hasPr || showCi);

  if (!hasChangesToCommit && !showCleanShip) {
    return null;
  }

  const canCommit = message.trim().length > 0 && !busy;
  const prDisabled = busy || (!hasPr && !shipInfo.ghReady);
  const prLabel = hasPr && prNumber ? `PR #${prNumber}` : hasPr ? "查看 PR" : "创建 PR";
  const prTitle = hasPr
    ? `打开 ${prLabel}`
    : shipInfo.ghReady
      ? "推送并创建 PR"
      : shipInfo.ghError || "需要安装并登录 GitHub CLI（gh）";

  return (
    <div className={s.shipBar} data-testid="review-ship-bar">
      {sensitiveBanner ? (
        <div
          className={s.sensitiveBanner}
          data-tone={sensitiveBanner.tone}
          role={sensitiveBanner.role}
          data-testid="review-sensitive-banner"
        >
          <span className={s.sensitiveIcon} aria-hidden="true">
            <SysShieldAlertIcon size={16} />
          </span>
          <div className={s.sensitiveBody}>
            <span>{sensitiveBanner.text}</span>
            {sensitiveBanner.subtext ? (
              <span className={s.sensitiveSubtext}>{sensitiveBanner.subtext}</span>
            ) : null}
            <div className={s.chipRow}>
              {sensitiveBanner.chips.slice(0, 4).map((filePath) => (
                <span key={filePath} className={s.sensitiveChip}>
                  {filePath}
                </span>
              ))}
              {sensitiveBanner.chips.length > 4 ? (
                <span className={s.sensitiveChip}>+{sensitiveBanner.chips.length - 4}</span>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {showCi && ci ? (
        <div className={s.ciBlock} data-testid="review-ci-block">
          <div className={s.ciStrip} data-status={ci.status} data-testid="review-ci-strip">
            <button
              type="button"
              className={s.ciLeft}
              aria-expanded={ci.status === "fail" ? ciExpanded : undefined}
              onClick={() => {
                if (ci.status === "fail") setCiExpanded((v) => !v);
              }}
            >
              <span className={s.ciDot} aria-hidden="true" />
              <span className={s.ciSummaryText}>
                {ci.status === "fail"
                  ? `${ci.failed} 项 CI 检查失败`
                  : ci.status === "pending"
                    ? `CI 检查进行中（${ci.pending} 项运行中）`
                    : `CI 检查通过（${ci.passed}/${ci.passed}）`}
              </span>
              {ci.status === "fail" && ci.failedItems.length > 0 ? (
                ciExpanded ? (
                  <CtrlChevronDownIcon size={12} aria-hidden="true" />
                ) : (
                  <CtrlChevronRightIcon size={12} aria-hidden="true" />
                )
              ) : null}
            </button>
            {ci.status === "fail" && onAskAgentFix ? (
              <button
                type="button"
                className={s.ciFixBtn}
                data-testid="review-ci-fix-btn"
                onClick={() => onAskAgentFix(buildCiFixPrompt(shipInfo))}
              >
                让 Agent 修复
              </button>
            ) : null}
          </div>

          {ci.status === "fail" && ciExpanded && ci.failedItems.length > 0 ? (
            <div className={s.ciFailedList} data-testid="review-ci-failed-list">
              {ci.failedItems.map((item) => (
                <div key={`${item.name}:${item.detail}`} className={s.ciFailedItem}>
                  <span className={s.ciFailedName}>{item.name}</span>
                  {item.detail ? <span className={s.ciFailedDetail}>{item.detail}</span> : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className={s.shipInner}>
        {hasChangesToCommit ? (
          <>
            <div className={s.commitInputWrap}>
              <input
                type="text"
                className={s.commitInput}
                value={message}
                onChange={(event) => onMessageChange(event.target.value)}
                onKeyDown={(event) => {
                  if (isImeComposingKeyboardEvent(event)) return;
                  if (matchesAction("editor.submit", event)) {
                    event.preventDefault();
                    if (canCommit) onCommit(commitDefault);
                  }
                }}
                placeholder={"输入提交说明（" + getShortcutHint("editor.submit") + " 提交）"}
                aria-label="提交说明"
                data-testid="review-commit-input"
                spellCheck={false}
              />
              <button
                type="button"
                className={s.aiGenBtn}
                disabled={busy || generatingCommitMsg}
                onClick={onGenerateCommitMsg}
                data-testid="review-ai-commit-msg-btn"
                title="根据未提交改动生成提交说明"
              >
                {generatingCommitMsg ? (
                  <LoadingIndicator size="xs" />
                ) : (
                  <AiTurboIcon size={12} aria-hidden="true" />
                )}
                <span>AI 生成说明</span>
              </button>
            </div>

            <div className={s.shipActionsRow}>
              <button
                type="button"
                className={`${s.primaryBtn} ${s.shipCommitGrow}`}
                disabled={!canCommit}
                onClick={() => onCommit(commitDefault)}
                data-testid="review-commit-btn"
              >
                {commitDefault === "commitPush" ? "提交并推送" : "提交"}
              </button>
              <Select
                controlSize="sm"
                fullWidth={false}
                value={commitDefault}
                disabled={busy}
                onChange={(event) => onSetCommitDefault(event.target.value as CommitAction)}
                aria-label="提交方式"
                title="默认提交方式"
              >
                <option value="commit">仅提交</option>
                <option value="commitPush">提交并推送</option>
              </Select>
              <button
                type="button"
                className={s.secondaryBtn}
                disabled={prDisabled}
                onClick={onPr}
                title={prTitle}
                aria-label={prLabel}
                data-testid="review-pr-btn"
              >
                <AiGitReviewIcon size={12} aria-hidden="true" />
                <span>{prLabel}</span>
                {hasPr ? <NavExternalIcon size={12} aria-hidden="true" /> : null}
              </button>
            </div>
          </>
        ) : (
          <div className={s.shipCleanRow} data-testid="review-clean-ship-row">
            <div className={s.shipCleanMeta}>
              <AiGitBranchIcon size={12} aria-hidden="true" />
              <span>{shipInfo.branch ?? "分离 HEAD"}</span>
              {aheadCount > 0 ? <span>· {aheadCount} 个提交待推送</span> : null}
            </div>
            <div className={s.shipCleanActions}>
              {aheadCount > 0 ? (
                <button
                  type="button"
                  className={s.primaryBtn}
                  disabled={busy}
                  onClick={onPush}
                  data-testid="review-push-btn"
                >
                  推送
                </button>
              ) : null}
              <button
                type="button"
                className={s.secondaryBtn}
                disabled={prDisabled}
                onClick={onPr}
                title={prTitle}
                aria-label={prLabel}
                data-testid="review-pr-btn"
              >
                <AiGitReviewIcon size={12} aria-hidden="true" />
                <span>{prLabel}</span>
                {hasPr ? <NavExternalIcon size={12} aria-hidden="true" /> : null}
              </button>
            </div>
          </div>
        )}

        {!hasPr && shipInfo.ghError ? (
          <div className={s.ghNotice} data-testid="review-gh-error">
            {shipInfo.ghReady ? `PR 状态读取失败：${shipInfo.ghError}` : `PR 暂不可用：${shipInfo.ghError}`}
          </div>
        ) : null}
      </div>
    </div>
  );
}
