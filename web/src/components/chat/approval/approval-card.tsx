import { useState } from "react";
import { useSetAtom } from "jotai";
import { useNavigate } from "react-router-dom";
import {
  ChatBookmarkIcon,
  ChatEditIcon,
  CtrlCloseIcon,
  SysClockIcon,
  SysWarnIcon,
} from "@hermes/icons";
import {
  ApprovalRespondParams,
  type ApprovalSaveRuleResult,
  type ApprovalSaveRuleStatus,
} from "@hermes/protocol";
import { getGatewayClient } from "@/lib/gateway-client";
import type { CanonicalApprovalChoice } from "@hermes/gateway-client";
import { localizeApprovalReason } from "@/lib/approval-reasons";
import { humanizeGatewayError } from "@/lib/gateway-result";
import { useGateway } from "@/hooks/use-gateway";
import { StableActionButton } from "@/components/ui/stable-action-button";
import { removeApprovalAtom, type PendingApproval } from "@/stores/chat";
import {
  buildSettledApprovalDecision,
  recordSettledDecisionAtom,
} from "@/stores/settled-decisions";
import { ApprovalCommandView } from "./approval-command";
import { ApprovalFileDiffView } from "./approval-file-diff";
import { ApprovalRunsOn } from "./approval-runs-on";
import s from "./approval-card.module.css";

export interface SaveRuleFeedback {
  tone: "ok" | "info" | "warn" | "err";
  message: string;
  /** When true, the save outcome is final and the Save Rule button should stay disabled. */
  settled: boolean;
}

const SAVE_RULE_COPY: Record<ApprovalSaveRuleStatus, Omit<SaveRuleFeedback, "message"> & {
  message: (keys?: string[] | null) => string;
}> = {
  saved: {
    tone: "ok",
    settled: true,
    message: (keys) =>
      keys?.length
        ? `已将规则（${keys.join("、")}）保存为后续自动放行规则；本次超时的命令不会重新执行。`
        : "已保存为后续自动放行规则；本次超时的命令不会重新执行。",
  },
  already_covered: {
    tone: "info",
    settled: true,
    message: () => "当前档案的允许规则已覆盖此类命令，无需重复保存；本次超时的命令不会重新执行。",
  },
  already_saved: {
    tone: "info",
    settled: true,
    message: () => "该超时审批的规则此前已保存，后续同类命令将自动放行；本次超时的命令不会重新执行。",
  },
  pending: {
    tone: "warn",
    settled: false,
    message: () => "该审批仍在等待确认中，请直接点击批准或拒绝。",
  },
  unknown: {
    tone: "warn",
    settled: true,
    message: () => "该超时审批记录已失效或已超过可保存时限，无法保存规则。",
  },
  not_allowed: {
    tone: "err",
    settled: true,
    message: () => "当前安全策略或审批权限不允许将该操作保存为持久规则。",
  },
  profile_gone: {
    tone: "err",
    settled: true,
    message: () => "发起该请求的档案已不存在，无法写入规则。",
  },
  not_saved: {
    tone: "err",
    settled: false,
    message: () => "规则未能写入配置（写入受阻或正在并发更新），请稍后重试。",
  },
};

export function saveRuleFeedback(result: ApprovalSaveRuleResult): SaveRuleFeedback {
  const entry = SAVE_RULE_COPY[result.status];
  return {
    tone: entry.tone,
    settled: entry.settled,
    message: entry.message(result.pattern_keys),
  };
}

function WhyExplanationLine({ why }: { why: string }) {
  const parts = why.split("`");
  return (
    <p className={s.whyLine} data-testid="approval-why">
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <code key={index} className={s.whyCode}>
            {part}
          </code>
        ) : (
          <span key={index}>{part}</span>
        ),
      )}
    </p>
  );
}

const APPROVAL_LABELS = {
  once: "允许执行",
  deny: "拒绝",
  session: "本会话允许同类操作",
  always: "始终允许同类操作",
} satisfies Record<CanonicalApprovalChoice, string>;

export interface ApprovalCardProps {
  approval: PendingApproval;
  profile?: string | null;
  /** Optional override for unit tests or custom containers. */
  onRespond?: (choice: "approve" | "deny" | "session" | "always") => Promise<void>;
  /** Optional override for unit tests or custom containers. */
  onSaveRule?: (sessionId: string, requestId: string) => Promise<ApprovalSaveRuleResult>;
  onDismiss?: () => void;
  onOpenSettings?: () => void;
}

export function ApprovalCard({
  approval,
  profile,
  onRespond,
  onSaveRule,
  onDismiss,
  onOpenSettings,
}: ApprovalCardProps) {
  const navigate = useNavigate();
  const gateway = useGateway();
  const removeApproval = useSetAtom(removeApprovalAtom);
  const recordSettledDecision = useSetAtom(recordSettledDecisionAtom);
  const [responding, setResponding] = useState<CanonicalApprovalChoice | null>(null);
  const [savingRule, setSavingRule] = useState(false);
  const [ruleFeedback, setRuleFeedback] = useState<SaveRuleFeedback | null>(null);
  const [error, setError] = useState<string | null>(null);

  const dismiss = () => {
    if (onDismiss) {
      onDismiss();
      return;
    }
    removeApproval({ sessionId: approval.sessionId, requestId: approval.requestId });
  };

  const openSettings = () => {
    if (onOpenSettings) {
      onOpenSettings();
      return;
    }
    navigate("/common#approval-mode");
  };

  const choices = approval.choices ?? (["once", "deny"] as const);
  const handleRespond = async (choice: CanonicalApprovalChoice) => {
    if (responding || approval.expired) return;
    setResponding(choice);
    setError(null);
    try {
      if (onRespond) {
        await onRespond(choice === "once" ? "approve" : choice);
      } else {
        const params = { session_id: approval.sessionId, request_id: approval.requestId, choice };
        // Keep the legacy schema single-use. Broader scopes are explicit
        // buttons on authority prompts and validated against their choices.
        const client = getGatewayClient();
        await client.request("approval.respond", client.isCanonicalGateway
          ? { ...params, ...(profile ? { profile } : {}), execution_generation: approval.executionGeneration }
          : ApprovalRespondParams.parse(params));
      }
      recordSettledDecision(buildSettledApprovalDecision(approval, choice, Date.now(), profile));
      dismiss();
    } catch (err) {
      const message = humanizeGatewayError(err);
      setError(message || "没能发送你的选择，请重试");
    } finally {
      setResponding(null);
    }
  };

  const handleSaveRule = async () => {
    if (savingRule || ruleFeedback?.settled) return;
    setSavingRule(true);
    setError(null);
    try {
      let result: ApprovalSaveRuleResult;
      if (onSaveRule) {
        result = await onSaveRule(approval.sessionId, approval.requestId);
      } else if (typeof gateway?.saveExpiredApprovalRule === "function") {
        result = await gateway.saveExpiredApprovalRule(
          approval.sessionId,
          approval.requestId,
          { profile },
        );
      } else {
        throw new Error("当前内核暂不支持保存超时审批规则");
      }
      setRuleFeedback(saveRuleFeedback(result));
    } catch (err) {
      const message = humanizeGatewayError(err);
      setRuleFeedback({
        tone: "err",
        settled: false,
        message: message || "保存规则失败，请稍后重试。",
      });
    } finally {
      setSavingRule(false);
    }
  };

  const isExpired = Boolean(approval.expired);
  const hasFileDiff = Boolean(approval.fileDiff);
  const showCommandBox = !hasFileDiff && Boolean(approval.command);
  const showReason =
    Boolean(approval.reason) && approval.reason?.trim() !== approval.command.trim();

  const headerTitle = isExpired
    ? "审批已超时（命令未执行）"
    : hasFileDiff
      ? "需要确认受保护文件写入"
      : "需要你确认";

  return (
    <section
      className={s.card}
      aria-label={headerTitle}
      data-expired={isExpired ? "true" : undefined}
      data-testid="approval-card"
    >
      {/* Keep headerTitle as direct text inside a direct child of .card so
          E2E/QA locators (`getByText("需要你确认").locator("..")`) resolve to the root card. */}
      <div className={s.header}>
        {isExpired ? (
          <SysClockIcon size={16} aria-hidden="true" />
        ) : hasFileDiff ? (
          <ChatEditIcon size={16} aria-hidden="true" />
        ) : (
          <SysWarnIcon size={16} aria-hidden="true" />
        )}
        {headerTitle}
        {isExpired ? (
          <button
            type="button"
            className={s.dismissBtn}
            aria-label="关闭超时审批卡片"
            onClick={dismiss}
          >
            <CtrlCloseIcon size={12} aria-hidden="true" />
          </button>
        ) : null}
      </div>

      <ApprovalRunsOn runsOn={approval.runsOn} boundary={approval.boundary} />

      {approval.fileDiff ? <ApprovalFileDiffView fileDiff={approval.fileDiff} /> : null}

      {showCommandBox ? <ApprovalCommandView command={approval.command} /> : null}

      {showReason ? (
        <p className={s.reason} title={approval.reason ?? undefined}>
          {localizeApprovalReason(approval.reason)}
        </p>
      ) : null}

      {approval.why ? <WhyExplanationLine why={approval.why} /> : null}

      {isExpired ? (
        <>
          <p className={s.expiredNotice} data-testid="approval-expired-notice">
            本次审批已超时并自动拒绝。仅可保存为后续自动放行规则，不会重新执行刚才超时的命令。
          </p>

          {approval.ruleProposal && approval.ruleProposal.pattern_keys.length > 0 ? (
            <div className={s.patternList} data-testid="approval-rule-patterns">
              {approval.ruleProposal.pattern_keys.map((key) => (
                <code key={key} className={s.patternChip}>
                  {key}
                </code>
              ))}
            </div>
          ) : null}

          {ruleFeedback ? (
            <p
              className={s.feedback}
              data-tone={ruleFeedback.tone}
              role={ruleFeedback.tone === "err" ? "alert" : "status"}
              data-testid="approval-save-rule-feedback"
            >
              {ruleFeedback.message}
            </p>
          ) : null}

          <div className={s.actions}>
            {approval.ruleProposal && approval.ruleProposal.pattern_keys.length > 0 ? (
              <StableActionButton
                type="button"
                className={s.btnSaveRule}
                leadingIcon={<ChatBookmarkIcon size={12} aria-hidden="true" />}
                label={ruleFeedback?.settled ? "已处理规则" : "保存为后续规则"}
                busyLabel="保存中…"
                reserveLabels={["保存为后续规则", "保存中…", "已处理规则"]}
                busy={savingRule}
                disabled={Boolean(ruleFeedback?.settled)}
                onClick={() => void handleSaveRule()}
                data-testid="approval-save-rule-btn"
              />
            ) : null}
            <button type="button" className={s.btnSecondary} onClick={dismiss}>
              关闭
            </button>
          </div>
        </>
      ) : (
        <>
          {error ? <div className={s.errorText} role="alert">发送失败：{error}</div> : null}
          <div className={s.actions}>
            {choices.map((choice) => (
              <StableActionButton
                key={choice}
                type="button"
                className={choice === "once" ? s.btnPrimary : s.btnSecondary}
                label={APPROVAL_LABELS[choice]}
                busyLabel="发送中…"
                busy={responding === choice}
                disabled={responding !== null}
                onClick={() => void handleRespond(choice)}
              />
            ))}
            <button
              type="button"
              className={s.btnGhost}
              onClick={openSettings}
              disabled={responding !== null}
            >
              调整审批模式
            </button>
          </div>
        </>
      )}
    </section>
  );
}
