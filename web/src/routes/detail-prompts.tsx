import { useEffect, useMemo, useRef, useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { SysHelpIcon, SysKeyIcon, SysLockIcon } from "@hermes/icons";
import { requestClarifyRespond, requestSecretRespond } from "@/lib/gateway-rpc";
import { humanizeGatewayError } from "@/lib/gateway-result";
import { clarifyChoiceLabel } from "@/lib/gateway-server-requests";
import { resolvePersistentSessionId } from "@/lib/session-map";
import { ApprovalCard } from "@/components/chat/approval";
import { SettledDecisionsList } from "@/components/chat/decision-outcome-row";
import { StableActionButton } from "@/components/ui/stable-action-button";
import {
  answerClarificationQuestionAtom,
  nextClarificationIndex,
  removeClarificationAtom,
  removeSecretPromptAtom,
  type PendingApproval,
  type PendingClarification,
  type PendingSecretPrompt,
  type StreamStatus,
} from "@/stores/chat";
import {
  buildSettledClarificationDecision,
  buildSettledSecretDecision,
  clearSettledDecisionsForSessionAtom,
  filterVisibleSettledDecisions,
  latestSettledDecisionBoundaryAt,
  normalizeSettledProfile,
  recordSettledDecisionAtom,
  selectSettledDecisions,
  settledDecisionsBySessionAtom,
  type TimelineDecisionBoundaryMessage,
} from "@/stores/settled-decisions";
import s from "./detail.module.css";

export function DetailPendingOverlays({
  pendingApproval,
  pendingSecret,
  pendingClarification,
  ownerProfile,
  sessionId,
  sessionIds,
  runtimeIsBusy,
  streamStatus,
  settledTurnAt,
  messages,
}: {
  pendingApproval?: PendingApproval | null;
  pendingSecret?: PendingSecretPrompt | null;
  pendingClarification?: PendingClarification | null;
  ownerProfile: string;
  sessionId?: string | null;
  sessionIds?: readonly (string | null | undefined)[];
  runtimeIsBusy?: boolean;
  streamStatus?: StreamStatus;
  settledTurnAt?: number;
  messages?: readonly TimelineDecisionBoundaryMessage[];
}) {
  // Never fall back to global `activeSessionIdAtom`: inactive Keep-Alive timeline
  // panels without an explicit sessionId or pending card must not display another
  // session's settled decisions (P1-2).
  const resolvedSessionId =
    sessionId ??
    pendingApproval?.sessionId ??
    pendingClarification?.sessionId ??
    pendingSecret?.sessionId ??
    null;
  const hasPendingCards = Boolean(pendingApproval || pendingSecret || pendingClarification);
  const clearSettledDecisions = useSetAtom(clearSettledDecisionsForSessionAtom);

  const canonicalSessionId = resolvedSessionId
    ? (resolvePersistentSessionId(resolvedSessionId) ?? resolvedSessionId)
    : "";
  const scopeKey = canonicalSessionId
    ? `${normalizeSettledProfile(ownerProfile)}:${canonicalSessionId}`
    : "";
  const clearTargetsRef = useRef<readonly (string | null | undefined)[]>([]);
  clearTargetsRef.current = [resolvedSessionId, ...(sessionIds ?? [])];

  const isActiveStream =
    streamStatus !== undefined
      ? streamStatus === "streaming" || streamStatus === "connecting"
      : Boolean(runtimeIsBusy);
  const previousTurnRef = useRef({
    scopeKey,
    wasBusy: Boolean(runtimeIsBusy),
    wasActiveStream: isActiveStream,
  });

  // Auto-clear settled decisions when an active turn settles (busy: true -> false)
  // and no pending decision cards remain. Guarding on `wasActiveStream` prevents
  // clearing during an idle reconnect micro-gap right as a card closes.
  useEffect(() => {
    const prev = previousTurnRef.current;
    previousTurnRef.current = {
      scopeKey,
      wasBusy: Boolean(runtimeIsBusy),
      wasActiveStream: isActiveStream,
    };
    if (!scopeKey || prev.scopeKey !== scopeKey) return;
    if (runtimeIsBusy === false && prev.wasBusy && prev.wasActiveStream && !hasPendingCards) {
      clearSettledDecisions({
        profile: ownerProfile,
        sessionIds: clearTargetsRef.current,
      });
    }
  }, [
    clearSettledDecisions,
    hasPendingCards,
    isActiveStream,
    ownerProfile,
    runtimeIsBusy,
    scopeKey,
  ]);

  const settledBySession = useAtomValue(settledDecisionsBySessionAtom);
  const rawSettledDecisions = selectSettledDecisions(
    settledBySession,
    ownerProfile,
    resolvedSessionId,
  );
  const latestBoundaryAt = useMemo(
    () => latestSettledDecisionBoundaryAt(messages),
    [messages],
  );
  const settledDecisions = useMemo(
    () =>
      filterVisibleSettledDecisions(rawSettledDecisions, {
        hasPendingCards,
        latestTimelineBoundaryAt: latestBoundaryAt,
        runtimeIsBusy,
        settledTurnAt,
      }),
    [hasPendingCards, latestBoundaryAt, rawSettledDecisions, runtimeIsBusy, settledTurnAt],
  );

  if (!hasPendingCards && settledDecisions.length === 0) {
    return null;
  }
  return (
    <>
      {settledDecisions.length > 0 ? (
        <SettledDecisionsList decisions={settledDecisions} />
      ) : null}
      {pendingApproval ? (
        <ApprovalCard
          key={`${ownerProfile}:${pendingApproval.sessionId}:${pendingApproval.requestId}`}
          approval={pendingApproval}
          profile={ownerProfile}
        />
      ) : null}
      {pendingSecret ? (
        <SecretPromptDialog
          key={`${ownerProfile}:${pendingSecret.requestId}`}
          request={pendingSecret}
          profile={ownerProfile}
        />
      ) : null}
      {pendingClarification ? (
        <ClarificationDialog
          key={JSON.stringify([ownerProfile, pendingClarification.sessionId, pendingClarification.requestId,
            pendingClarification.executionGeneration, Object.keys(pendingClarification.answers ?? {}).length])}
          profile={ownerProfile}
          request={pendingClarification}
        />
      ) : null}
    </>
  );
}

function ClarificationOptions({ options, multiple, chosen, disabled, name, onChange }: {
  options: string[];
  multiple: boolean;
  chosen: string[];
  disabled: boolean;
  name: string;
  onChange: (chosen: string[]) => void;
}) {
  const toggle = (option: string, checked: boolean) => {
    if (!multiple) onChange([option]);
    else onChange(checked ? [...chosen, option] : chosen.filter((item) => item !== option));
  };
  return (
    <div className={s.clarificationChoices}>
      {options.map((option) => (
        <label key={option}>
          <input
            type={multiple ? "checkbox" : "radio"}
            name={name}
            checked={chosen.includes(option)}
            disabled={disabled}
            onChange={(event) => toggle(option, event.target.checked)}
          />
          {clarifyChoiceLabel(option)}
        </label>
      ))}
    </div>
  );
}

/** 手写的回答优先；多选交 JSON 数组，单选交选项原文。什么都没填时返回 null。 */
function clarificationAnswer(typed: string, chosen: string[], multiple: boolean): string | null {
  const written = typed.trim();
  if (written) return written;
  if (chosen.length === 0) return null;
  return multiple ? JSON.stringify(chosen) : chosen[0];
}

/** 送出一个回答，返回这组提问是否还有没答的题；单题（没有 qid）总是 false。 */
async function sendClarificationAnswer(request: PendingClarification, profile: string, answer: string, qid?: string): Promise<boolean> {
  const reply = await requestClarifyRespond(request, profile, answer, qid);
  return qid !== undefined && Array.isArray(reply?.remaining) && reply.remaining.length > 0;
}

export function ClarificationDialog({ request, profile }: { request: PendingClarification; profile: string }) {
  const closeCard = useSetAtom(removeClarificationAtom);
  const saveAnswer = useSetAtom(answerClarificationQuestionAtom);
  const recordSettledDecision = useSetAtom(recordSettledDecisionAtom);
  const [chosen, setChosen] = useState<string[]>([]);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");

  const step = nextClarificationIndex(request);
  const batchItem = request.questions?.[step];
  const current = batchItem ?? request;
  const total = request.questions?.length ?? 0;
  const progress = batchItem && total > 1 ? `（第 ${step + 1}/${total} 题）` : "";
  const answer = clarificationAnswer(typed, chosen, current.multiSelect);

  const submitAnswer = async () => {
    if (busy || answer === null) return;
    setBusy(true);
    setFailure("");
    try {
      const hasMore = await sendClarificationAnswer(request, profile, answer, batchItem?.qid);
      recordSettledDecision(
        buildSettledClarificationDecision(
          request,
          current.question,
          current.choices,
          current.multiSelect,
          answer,
          batchItem?.qid,
          Date.now(),
          profile,
        ),
      );
      if (hasMore && batchItem) {
        saveAnswer({ sessionId: request.sessionId, requestId: request.requestId, qid: batchItem.qid, answer });
        setChosen([]);
        setTyped("");
      } else {
        closeCard(request);
      }
    } catch (cause) {
      setFailure(humanizeGatewayError(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className={s.approvalCard}
      aria-label="补充信息"
      onSubmit={(event) => {
        event.preventDefault();
        void submitAnswer();
      }}
    >
      <div className={s.approvalHeader}>
        <SysHelpIcon size={16} aria-hidden="true" />
        <span>{current.question}{progress}</span>
      </div>
      <ClarificationOptions
        options={current.choices}
        multiple={current.multiSelect}
        chosen={chosen}
        disabled={busy}
        name={request.requestId}
        onChange={setChosen}
      />
      <textarea
        className={s.clarificationInput}
        aria-label="补充回答"
        placeholder="也可以输入自己的回答"
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
        disabled={busy}
      />
      {failure && <div className={s.approvalError}>发送失败：{failure}</div>}
      <div className={s.approvalActions}>
        <StableActionButton
          className={s.approvalApprove}
          type="submit"
          label="提交回答"
          busyLabel="发送中…"
          busy={busy}
          disabled={answer === null}
        />
      </div>
    </form>
  );
}

// sudo 密码 / 密钥输入。旧内核走 sudo.respond {password} / secret.respond {value}，
// 新内核由 GatewayClient 按 request_id 改成服务端请求的 response 帧。空字符串 = 跳过。
export function SecretPromptDialog({
  request,
  profile,
}: {
  request: PendingSecretPrompt;
  profile?: string | null;
}) {
  const remove = useSetAtom(removeSecretPromptAtom);
  const recordSettledDecision = useSetAtom(recordSettledDecisionAtom);
  const [value, setValue] = useState("");
  const [sending, setSending] = useState<"submit" | "skip" | null>(null);
  const [error, setError] = useState("");
  const isSudo = request.kind === "sudo";
  const respond = async (answer: string, action: "submit" | "skip") => {
    if (sending) return;
    setSending(action);
    setError("");
    try {
      await requestSecretRespond(request.kind, request.requestId, answer);
      recordSettledDecision(buildSettledSecretDecision(request, action, Date.now(), profile));
      setValue("");
      remove(request);
    } catch (err) {
      setError(humanizeGatewayError(err));
    } finally {
      setSending(null);
    }
  };
  const title = isSudo ? "需要 sudo 密码" : `需要填写 ${request.envVar || "密钥"}`;
  return (
    <form className={s.approvalCard} aria-label={title} onSubmit={(event) => { event.preventDefault(); if (value) void respond(value, "submit"); }}>
      <div className={s.approvalHeader}>
        {isSudo ? (
          <SysLockIcon size={16} aria-hidden="true" />
        ) : (
          <SysKeyIcon size={16} aria-hidden="true" />
        )}
        <span>{title}</span>
      </div>
      {isSudo && request.command && <div className={s.approvalCommand}>{request.command}</div>}
      {!isSudo && request.prompt && <div className={s.approvalReason}>{request.prompt}</div>}
      <input
        className={s.secretInput}
        type="password"
        autoComplete="off"
        aria-label={isSudo ? "sudo 密码" : "密钥"}
        placeholder={isSudo ? "输入本机登录密码，只用于这条命令" : "粘贴后提交，会写入当前档案的 .env"}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        disabled={sending !== null}
        autoFocus
      />
      {error && <div className={s.approvalError}>发送失败：{error}</div>}
      <div className={s.approvalActions}>
        <StableActionButton
          className={s.approvalApprove}
          type="submit"
          label="提交"
          busyLabel="发送中…"
          busy={sending === "submit"}
          disabled={sending !== null || !value}
        />
        <StableActionButton
          className={s.approvalDeny}
          type="button"
          label="跳过"
          busyLabel="发送中…"
          busy={sending === "skip"}
          disabled={sending !== null}
          onClick={() => void respond("", "skip")}
        />
      </div>
    </form>
  );
}
