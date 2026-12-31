import { getShortcutHint } from "@/lib/shortcut-registry";
import { isProviderWaitStatusKind } from "@/components/chat/composer-telemetry-ribbon";

// #739：历史消息接口失败（如后端 500）时，之前会退化成「还没有消息」空态，
// 用户以为对话被清空。这里给出明确提示；记录本身仍在后端，修好或重试后可再打开。
export function historyLoadFailureStatus(
  failed: boolean,
  error: unknown,
  renderedCount: number,
): string | undefined {
  if (!failed || renderedCount > 0) return undefined;
  const reason = error instanceof Error && error.message ? `（${error.message}）` : "";
  return `历史消息加载失败${reason}。对话记录没有被删除，请稍后重新打开这个对话，或到「高级 → 观测与诊断 → 运行日志」查看原因。`;
}

// 错误已由时间线错误卡展示；provider_wait/retry/stalled 在流式回复时已写入 ProgressBlock，不重复展示。
// 中途收到 session.info(running=true) 但尚无 activeAssistantId（且未处于审批/提问阻塞或已中断）时，
// 即使历史里已有用户消息也保留回合级「正在处理，请稍候…」状态，不在 runtime 中伪造空助手行。
export function resolveDetailTimelineStatus(input: {
  runtimeIsBusy: boolean;
  interrupted?: boolean;
  hasActiveBlocker: boolean;
  hasStreamingAssistant: boolean;
  statusKind?: string;
  statusMessage?: string;
  historyLoadFailed: boolean;
  historyLoadError: unknown;
  renderedCount: number;
}): string | undefined {
  const hideTimelineStatus =
    input.statusKind === "error" ||
    isProviderWaitStatusKind(input.statusKind);
  return (
    (hideTimelineStatus ? undefined : input.statusMessage?.trim() || undefined) ||
    (input.runtimeIsBusy &&
    !input.interrupted &&
    !input.hasActiveBlocker &&
    !input.hasStreamingAssistant
      ? "正在处理，请稍候…"
      : undefined) ||
    historyLoadFailureStatus(input.historyLoadFailed, input.historyLoadError, input.renderedCount)
  );
}

export function jumpToTraceMessage(messageId: string): void {
  const escaped =
    typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(messageId)
      : messageId.replace(/"/g, '\\"');
  const row = document.querySelector<HTMLElement>(`[data-message-id="${escaped}"]`);
  row?.scrollIntoView({ behavior: "smooth", block: "center" });
}

export function formatPreviewToggleTitle(isMac: boolean, subagentActive: number): string {
  const shortcut = "预览面板（" + getShortcutHint("chat.toggle-preview", { isMac }) + "）";
  return subagentActive > 0 ? `${shortcut} · ${subagentActive} 个子 Agent 运行中` : shortcut;
}

