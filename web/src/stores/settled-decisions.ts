import { atom } from "jotai";
import type { ApprovalFileDiff } from "@hermes/protocol";
import type { CanonicalApprovalChoice } from "@hermes/gateway-client";
import { clarifyChoiceLabel } from "@/lib/gateway-server-requests";
import type {
  PendingApproval,
  PendingClarification,
  PendingSecretPrompt,
} from "./chat-runtime/types";

export const MAX_SETTLED_DECISIONS_PER_SESSION = 20;

export type SettledDecisionKind = "approval" | "clarification" | "secret";
export type SettledDecisionTone = "approved" | "denied" | "answered" | "skipped";

export interface SettledDecisionDetail {
  title: string;
  command?: string;
  reason?: string;
  why?: string;
  runsOn?: string;
  fileDiff?: Pick<ApprovalFileDiff, "path" | "diff" | "partial">;
  question?: string;
  choices?: string[];
  chosenAnswer?: string;
  chosenOptions?: string[];
  envVar?: string;
  secretKind?: "sudo" | "secret";
}

export interface SettledDecision {
  id: string;
  sessionId: string;
  requestId: string;
  kind: SettledDecisionKind;
  tone: SettledDecisionTone;
  /** Compact 1-line conclusion displayed in DecisionOutcomeRow. */
  summary: string;
  /** Short outcome badge shown in the read-only review dialog. */
  outcomeLabel: string;
  /** Epoch ms when the user settled this decision. */
  settledAt: number;
  /** Read-only snapshot of the prompt and chosen outcome (never stores raw secret values). */
  detail: SettledDecisionDetail;
}

export type SettledDecisionInput = Omit<SettledDecision, "id" | "settledAt"> & {
  id?: string;
  settledAt?: number;
};

function compactSnippet(text: string | undefined, maxChars = 72): string {
  const clean = (text ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1)}…`;
}

export function buildSettledApprovalDecision(
  approval: PendingApproval,
  choice: CanonicalApprovalChoice,
  settledAt = Date.now(),
): SettledDecision {
  const target = approval.fileDiff?.path
    ? approval.fileDiff.path
    : compactSnippet(approval.command, 64);

  const outcomeByChoice: Record<
    CanonicalApprovalChoice,
    { label: string; prefix: string; tone: SettledDecisionTone }
  > = {
    once: { label: "已允许本次执行", prefix: "已允许本次执行", tone: "approved" },
    session: { label: "本会话允许同类操作", prefix: "已在本会话允许", tone: "approved" },
    always: { label: "始终允许同类操作", prefix: "已始终允许", tone: "approved" },
    deny: { label: "已拒绝", prefix: "已拒绝", tone: "denied" },
  };
  const meta = outcomeByChoice[choice];
  const summary = target ? `${meta.prefix}：${target}` : meta.prefix;

  return {
    id: `approval:${approval.sessionId}:${approval.requestId}`,
    sessionId: approval.sessionId,
    requestId: approval.requestId,
    kind: "approval",
    tone: meta.tone,
    summary,
    outcomeLabel: meta.label,
    settledAt,
    detail: {
      title: approval.fileDiff ? "受保护文件写入审批" : "命令执行审批",
      ...(approval.command ? { command: approval.command } : {}),
      ...(approval.reason ? { reason: approval.reason } : {}),
      ...(approval.why ? { why: approval.why } : {}),
      ...(approval.runsOn ? { runsOn: approval.runsOn } : {}),
      ...(approval.fileDiff
        ? {
            fileDiff: {
              path: approval.fileDiff.path,
              diff: approval.fileDiff.diff,
              partial: approval.fileDiff.partial,
            },
          }
        : {}),
    },
  };
}

function parseChosenOptions(answer: string, choices: readonly string[], multiSelect: boolean): string[] {
  if (multiSelect) {
    try {
      const parsed = JSON.parse(answer);
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === "string");
      }
    } catch {
      // User typed a custom free-text response instead of picking checkboxes.
    }
  }
  return choices.includes(answer) ? [answer] : [];
}

export function buildSettledClarificationDecision(
  request: PendingClarification,
  questionText: string,
  choices: readonly string[],
  multiSelect: boolean,
  answer: string,
  qid?: string,
  settledAt = Date.now(),
): SettledDecision {
  const chosenOptions = parseChosenOptions(answer, choices, multiSelect);
  const displayAnswer =
    chosenOptions.length > 0
      ? chosenOptions.map((opt) => clarifyChoiceLabel(opt)).join("、")
      : answer.trim();
  const isPickedOption = chosenOptions.length > 0;
  const prefix = isPickedOption ? "已选择" : "已回复";
  const snippet = compactSnippet(displayAnswer, 72);

  return {
    id: qid
      ? `clarify:${request.sessionId}:${request.requestId}:${qid}`
      : `clarify:${request.sessionId}:${request.requestId}`,
    sessionId: request.sessionId,
    requestId: request.requestId,
    kind: "clarification",
    tone: "answered",
    summary: snippet ? `${prefix}：${snippet}` : prefix,
    outcomeLabel: isPickedOption ? "已选择方案" : "已提交补充回答",
    settledAt,
    detail: {
      title: "补充信息确认",
      question: questionText,
      choices: [...choices],
      chosenAnswer: displayAnswer,
      chosenOptions,
    },
  };
}

export function buildSettledSecretDecision(
  request: PendingSecretPrompt,
  action: "submit" | "skip",
  settledAt = Date.now(),
): SettledDecision {
  const isSudo = request.kind === "sudo";
  const target = isSudo
    ? compactSnippet(request.command, 60)
    : (request.envVar?.trim() || "密钥");

  const summary =
    action === "submit"
      ? isSudo
        ? target
          ? `已提交 sudo 密码：${target}`
          : "已提交 sudo 密码"
        : `已提交密钥：${target}`
      : isSudo
        ? target
          ? `已跳过 sudo 密码：${target}`
          : "已跳过 sudo 密码"
        : `已跳过密钥填写：${target}`;

  // SECURITY: Never store raw password or secret values in settled decision history.
  return {
    id: `secret:${request.sessionId}:${request.requestId}`,
    sessionId: request.sessionId,
    requestId: request.requestId,
    kind: "secret",
    tone: action === "submit" ? "approved" : "skipped",
    summary,
    outcomeLabel: action === "submit" ? (isSudo ? "已提交密码" : "已提交密钥") : "已跳过",
    settledAt,
    detail: {
      title: isSudo ? "sudo 密码确认" : `密钥确认（${target}）`,
      ...(isSudo && request.command ? { command: request.command } : {}),
      ...(!isSudo && request.prompt ? { reason: request.prompt } : {}),
      ...(!isSudo && request.envVar ? { envVar: request.envVar } : {}),
      secretKind: request.kind,
    },
  };
}

export const settledDecisionsBySessionAtom = atom<Record<string, SettledDecision[]>>({});

export const recordSettledDecisionAtom = atom(
  null,
  (get, set, input: SettledDecisionInput) => {
    const sessionId = input.sessionId?.trim();
    if (!sessionId) return;
    const settledAt = input.settledAt ?? Date.now();
    const entry: SettledDecision = {
      ...input,
      sessionId,
      settledAt,
      id: input.id ?? `${input.kind}:${sessionId}:${input.requestId}:${settledAt}`,
    };
    const map = get(settledDecisionsBySessionAtom);
    const existing = map[sessionId] ?? [];
    const deduped = existing.filter((item) => item.id !== entry.id);
    const nextList = [...deduped, entry].slice(-MAX_SETTLED_DECISIONS_PER_SESSION);
    set(settledDecisionsBySessionAtom, {
      ...map,
      [sessionId]: nextList,
    });
  },
);

export const clearSettledDecisionsForSessionAtom = atom(
  null,
  (get, set, sessionId: string) => {
    const map = get(settledDecisionsBySessionAtom);
    if (!(sessionId in map)) return;
    const next = { ...map };
    delete next[sessionId];
    set(settledDecisionsBySessionAtom, next);
  },
);
