import type { getDefaultStore } from "jotai";
import { chatRuntimeBySessionAtom } from "@/stores/chat";
import { promptNoticeKey, promptNoticesAtom, type SessionPromptNotice } from "@/stores/prompt-recovery";

export type PromptRecoverySemantics = "uncertain" | "rejected" | "failed" | "busy";

export interface PromptNoticeSemanticsInput {
  status: SessionPromptNotice["status"];
  reason: string;
  /** Optional explicit semantics override (e.g. from outbox envelope or tests). */
  semantics?: Exclude<PromptRecoverySemantics, "busy">;
  /** Structured refusal flag propagated from `prompt-delivery.ts`. */
  rejected?: boolean;
}

export interface PromptRecoveryActionSet {
  semantics: PromptRecoverySemantics;
  label: string;
  busy: boolean;
  /** Show "检查状态" button (uncertain delivery only). */
  showCheck: boolean;
  /** Show "重试" / "重新发送" button (hidden for rejected prompts). */
  showResend: boolean;
  resendLabel: string;
  /** Show "编辑修改" button (hidden for uncertain delivery to prevent double-execution). */
  showEdit: boolean;
  /** Show "移除" button (hidden for uncertain delivery to prevent double-execution). */
  showDismiss: boolean;
}

const TRANSIENT_NETWORK_PATTERNS: readonly RegExp[] = [
  /econnrefused|connection refused|连接被拒绝|连接已断开|连接中断/i,
  /econnreset|etimedout|ehostunreach|enetunreach|socket hang up|network error|websocket/i,
  /超时|timeout|timed out|稍后重试|暂时不可用|service unavailable|503|502|504/i,
];

const REJECTED_REASON_PATTERNS: readonly RegExp[] = [
  /(?:请求|操作|发送|消息|服务端)被拒绝|outbox_refused|request rejected|refused by/i,
  /参数(?:无效|错误)|invalid[_ ]params|-32602/i,
  /暂不支持|不支持|method not found|unsupported|-32601/i,
  /无权限|权限不足|permission[_ ]denied|forbidden|403/i,
  /不存在|找不到(?:文件|附件|目录|会话)|not[_ ]found|no such file|ENOENT/i,
  /超过(?:大小|上限|限制)|too large|payload too large|空文件/i,
  /已归档|只读|read[- ]?only|archived/i,
  /档案已切换|切回原档案/i,
  /内容为空|消息不能为空/i,
  /待切换模型尚需确认|尚未绑定当前会话模型|会话模型已变更/i,
];

export function isRejectedPromptReason(reason: string | null | undefined): boolean {
  const text = (reason ?? "").trim();
  if (!text) return false;
  // Network/transport refusals (e.g. ECONNREFUSED / "连接被拒绝") are transient & retryable.
  if (TRANSIENT_NETWORK_PATTERNS.some((pattern) => pattern.test(text))) return false;
  return REJECTED_REASON_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * Resolve actionable recovery buttons for an outbox/delivery prompt notice:
 * - `uncertain`: only "检查状态" and "重新发送" (hides edit & dismiss to avoid double-execution)
 * - `rejected`: only "编辑修改" and "移除" (hides futile retry)
 * - `failed`: "重试", "编辑修改", and "移除"
 */
export function classifyPromptNotice(notice: PromptNoticeSemanticsInput): PromptRecoveryActionSet {
  if (notice.status === "checking" || notice.status === "retrying") {
    return {
      semantics: "busy",
      label: notice.status === "checking" ? "正在确认是否已发送…" : "正在重新发送…",
      busy: true,
      showCheck: false,
      showResend: true,
      resendLabel: "重新发送",
      showEdit: false,
      showDismiss: false,
    };
  }

  if (notice.status === "uncertain" || notice.semantics === "uncertain") {
    return {
      semantics: "uncertain",
      label: "可能已发送",
      busy: false,
      showCheck: true,
      showResend: true,
      resendLabel: "重新发送",
      showEdit: false,
      showDismiss: false,
    };
  }

  const isRejected =
    notice.semantics === "rejected" ||
    notice.rejected === true ||
    (notice.semantics !== "failed" && notice.rejected !== false && isRejectedPromptReason(notice.reason));

  if (isRejected) {
    return {
      semantics: "rejected",
      label: "发送被拒绝",
      busy: false,
      showCheck: false,
      showResend: false,
      resendLabel: "重试",
      showEdit: true,
      showDismiss: true,
    };
  }

  return {
    semantics: "failed",
    label: "未发送",
    busy: false,
    showCheck: false,
    showResend: true,
    resendLabel: "重试",
    showEdit: true,
    showDismiss: true,
  };
}

/** Merge a recovered failed prompt with any non-empty draft already in the composer so edits are never silently lost. */
export function mergeNoticeTextWithDraft(
  noticeText: string,
  existingDraft: string | null | undefined,
): string {
  const incoming = noticeText.trim();
  const current = (existingDraft ?? "").trim();
  if (!incoming) return existingDraft ?? "";
  if (!current || current === incoming) return noticeText;
  return `${existingDraft!.trimEnd()}\n\n${noticeText}`;
}

type JotaiStore = ReturnType<typeof getDefaultStore>;

function removeOptimisticMessageForNotice(store: JotaiStore, notice: SessionPromptNotice): void {
  const matchUserId = notice.messageId;
  const suffix = matchUserId.startsWith("live-user-") ? matchUserId.slice("live-user-".length) : "";
  const matchAssistantId = suffix ? `live-assistant-${suffix}` : "";
  store.set(chatRuntimeBySessionAtom, (state) => {
    let changed = false;
    let next: typeof state | null = null;
    for (const [sid, runtime] of Object.entries(state)) {
      if (!runtime?.messages?.length) continue;
      const hasUser = runtime.messages.some((m) => m.id === matchUserId);
      if (!hasUser) continue;
      const filtered = runtime.messages.filter((m) => {
        if (m.id === matchUserId) return false;
        if (matchAssistantId && m.id === matchAssistantId && m.parts.length === 0) return false;
        return true;
      });
      if (filtered.length !== runtime.messages.length) {
        if (!next) next = { ...state };
        const clearError =
          runtime.streamStatus === "error" &&
          (!runtime.activeAssistantId || runtime.activeAssistantId === matchAssistantId);
        next[sid] = {
          ...runtime,
          ...(clearError
            ? { streamStatus: "idle", statusMessage: "", statusKind: undefined, activeAssistantId: undefined }
            : {}),
          messages: filtered,
        };
        changed = true;
      }
    }
    return changed && next ? next : state;
  });
}

/** Dismiss a failed/rejected prompt notice and clear its unsent optimistic bubble cleanly. */
export function dismissPromptNotice(store: JotaiStore, notice: SessionPromptNotice): void {
  notice.dismiss?.();
  const exactKey = promptNoticeKey(notice.profile, notice.sessionId, notice.messageId);
  store.set(promptNoticesAtom, (state) => {
    if (!(exactKey in state)) {
      let changed = false;
      const next = { ...state };
      for (const [key, item] of Object.entries(state)) {
        if (
          item.messageId === notice.messageId &&
          item.sessionId === notice.sessionId &&
          item.profile === notice.profile
        ) {
          delete next[key];
          changed = true;
        }
      }
      return changed ? next : state;
    }
    const next = { ...state };
    delete next[exactKey];
    return next;
  });
  removeOptimisticMessageForNotice(store, notice);
}

/** Pull a failed/rejected prompt's text back into the composer draft (merging with existing draft) and clear the notice. */
export function pullPromptNoticeToComposer(
  store: JotaiStore,
  notice: SessionPromptNotice,
  onPrefillComposer: (text: string) => void,
  readCurrentDraft?: () => string | null | undefined,
): void {
  const merged = mergeNoticeTextWithDraft(notice.text, readCurrentDraft?.());
  dismissPromptNotice(store, notice);
  if (merged) {
    onPrefillComposer(merged);
  }
}
