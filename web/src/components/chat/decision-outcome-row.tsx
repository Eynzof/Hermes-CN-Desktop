import { useState } from "react";
import { CtrlChevronDownIcon, CtrlChevronRightIcon, CtrlChevronUpIcon } from "@hermes/icons";
import { Button, Dialog } from "@hermes/shared-ui";
import { formatLocalResetTime } from "@/lib/local-clock";
import { localizeApprovalReason } from "@/lib/approval-reasons";
import { clarifyChoiceLabel } from "@/lib/gateway-server-requests";
import { describeRunsOn } from "./approval/approval-runs-on";
import type { SettledDecision } from "@/stores/settled-decisions";
import s from "./decision-outcome-row.module.css";

function classifyDiffLine(line: string): "add" | "remove" | "hunk" | "context" {
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+") && !line.startsWith("+++")) return "add";
  if (line.startsWith("-") && !line.startsWith("---")) return "remove";
  return "context";
}

function DecisionReviewDialog({
  decision,
  open,
  onOpenChange,
}: {
  decision: SettledDecision;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { detail } = decision;
  const settledTime = formatLocalResetTime(decision.settledAt) ?? "";
  const runsOnInfo = describeRunsOn(detail.runsOn);
  const chosenSet = new Set(detail.chosenOptions ?? []);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content size="md" aria-describedby={undefined} data-testid="decision-review-dialog">
          <Dialog.Header>
            <Dialog.Title>{detail.title}</Dialog.Title>
          </Dialog.Header>
          <Dialog.Body>
            <div className={s.dialogMeta}>
              <span className={s.outcomeBadge} data-tone={decision.tone}>
                <span className={s.dot} data-tone={decision.tone} aria-hidden="true" />
                {decision.outcomeLabel}
              </span>
              {settledTime ? <span>处理时间：{settledTime}</span> : null}
              {runsOnInfo ? <span>{runsOnInfo.label}</span> : null}
            </div>

            {detail.question ? (
              <div className={s.detailSection}>
                <span className={s.detailLabel}>原问题</span>
                <p className={s.detailText}>{detail.question}</p>
              </div>
            ) : null}

            {detail.choices && detail.choices.length > 0 ? (
              <div className={s.detailSection}>
                <span className={s.detailLabel}>原可选项</span>
                <ul className={s.choiceList}>
                  {detail.choices.map((option) => {
                    const picked = chosenSet.has(option);
                    return (
                      <li
                        key={option}
                        className={s.choiceItem}
                        data-chosen={picked ? "true" : undefined}
                      >
                        <span>{clarifyChoiceLabel(option)}</span>
                        {picked ? <span>已选</span> : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}

            {detail.chosenAnswer ? (
              <div className={s.detailSection}>
                <span className={s.detailLabel}>已提交回答</span>
                <p className={s.detailText} data-testid="decision-review-answer">
                  {detail.chosenAnswer}
                </p>
              </div>
            ) : null}

            {detail.fileDiff ? (
              <div className={s.detailSection}>
                <span className={s.detailLabel}>文件写入变更（{detail.fileDiff.path}）</span>
                <pre className={s.detailCode} data-testid="decision-review-diff">
                  {detail.fileDiff.diff.split("\n").map((line, index) => (
                    <code
                      key={index}
                      className={s.diffLine}
                      data-kind={classifyDiffLine(line)}
                    >
                      {line}
                      {"\n"}
                    </code>
                  ))}
                </pre>
              </div>
            ) : null}

            {detail.command ? (
              <div className={s.detailSection}>
                <span className={s.detailLabel}>命令</span>
                <pre className={s.detailCode} data-testid="decision-review-command">
                  {detail.command}
                </pre>
              </div>
            ) : null}

            {detail.reason ? (
              <div className={s.detailSection}>
                <span className={s.detailLabel}>说明</span>
                <p className={s.detailText} title={detail.reason}>
                  {localizeApprovalReason(detail.reason)}
                </p>
              </div>
            ) : null}

            {detail.why ? (
              <div className={s.detailSection}>
                <span className={s.detailLabel}>触发原因</span>
                <p className={s.detailText}>{detail.why}</p>
              </div>
            ) : null}

            {decision.kind === "secret" ? (
              <p className={s.readonlyNote}>
                出于安全考虑，密码与密钥明文不会保存在已处理记录中。
              </p>
            ) : (
              <p className={s.readonlyNote}>该记录仅供只读回看，不能再次修改或重复提交。</p>
            )}
          </Dialog.Body>
          <Dialog.Footer>
            <Dialog.Close asChild>
              <Button type="button" variant="outline" size="sm">
                关闭
              </Button>
            </Dialog.Close>
          </Dialog.Footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * Compact 1-line reviewable outcome row for a settled Approval / Clarification / Secret card (`H247` / 1.7).
 */
export function DecisionOutcomeRow({ decision }: { decision: SettledDecision }) {
  const [open, setOpen] = useState(false);
  const timeLabel = formatLocalResetTime(decision.settledAt) ?? "";

  return (
    <>
      <button
        type="button"
        className={s.row}
        data-testid="decision-outcome-row"
        data-kind={decision.kind}
        data-tone={decision.tone}
        aria-label={`查看已处理记录：${decision.summary}`}
        onClick={() => setOpen(true)}
      >
        <span className={s.dot} data-tone={decision.tone} aria-hidden="true" />
        <span className={s.summary}>{decision.summary}</span>
        {timeLabel ? <span className={s.time}>{timeLabel}</span> : null}
        <CtrlChevronRightIcon size={12} className={s.chevron} aria-hidden="true" />
      </button>
      {open ? (
        <DecisionReviewDialog decision={decision} open={open} onOpenChange={setOpen} />
      ) : null}
    </>
  );
}

const DEFAULT_VISIBLE_SETTLED_COUNT = 2;

/**
 * Renders settled decisions inside `DetailPendingOverlays`.
 * Keeps at most 2 latest rows visible by default and folds older ones behind a
 * quiet summary toggle so settled history never crowds the composer.
 */
export function SettledDecisionsList({
  decisions,
}: {
  decisions: readonly SettledDecision[];
}) {
  const [expanded, setExpanded] = useState(false);
  if (decisions.length === 0) return null;

  const hiddenCount = Math.max(0, decisions.length - DEFAULT_VISIBLE_SETTLED_COUNT);
  const visibleItems =
    expanded || hiddenCount === 0
      ? decisions
      : decisions.slice(decisions.length - DEFAULT_VISIBLE_SETTLED_COUNT);

  return (
    <div
      className={s.stack}
      data-testid="settled-decisions-list"
      aria-label="已处理的确认记录"
    >
      {hiddenCount > 0 ? (
        <button
          type="button"
          className={s.collapseToggle}
          aria-expanded={expanded}
          data-testid="settled-decisions-toggle"
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? (
            <>
              <CtrlChevronUpIcon size={12} aria-hidden="true" />
              <span>收起其余 {hiddenCount} 条已处理记录</span>
            </>
          ) : (
            <>
              <CtrlChevronDownIcon size={12} aria-hidden="true" />
              <span>展开其余 {hiddenCount} 条已处理记录（共 {decisions.length} 条）</span>
            </>
          )}
        </button>
      ) : null}
      {visibleItems.map((decision) => (
        <DecisionOutcomeRow key={decision.id} decision={decision} />
      ))}
    </div>
  );
}
