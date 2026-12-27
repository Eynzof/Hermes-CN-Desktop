import type { HermesUIMessage } from "@hermes/protocol";
import type { AssistantTurnBlock, ChatSessionRuntime, StreamStatus } from "@/stores/chat";

export const ACTIVE_ASSISTANT_FALLBACK_PROGRESS = "思考中…";

const NON_PROGRESS_STATUS_KINDS = new Set(["error", "warn"]);

export interface ChatMessageProjectionOptions {
  /** Currently active streaming assistant message ID from live runtime. */
  activeAssistantId?: string;
  /** True when the current turn was manually interrupted (Stop). */
  interrupted?: boolean;
  /** True when an approval, clarification, or secret prompt is awaiting user input. */
  hasActiveBlocker?: boolean;
  /** Optional runtime status message reused as display-only fallback progress text. */
  statusMessage?: string;
  /** Optional runtime status kind; error/warn statuses are never reused as fallback progress text. */
  statusKind?: string;
}

export interface RuntimeProjectionContext {
  streamStatus: StreamStatus;
  activeAssistantId?: string;
  interrupted?: boolean;
  hasActiveBlocker?: boolean;
  statusMessage?: string;
  statusKind?: string;
}

export function chatMessageProjectionOptionsFromRuntime(
  runtime:
    | RuntimeProjectionContext
    | Pick<
        ChatSessionRuntime,
        | "streamStatus"
        | "activeAssistantId"
        | "interrupted"
        | "pendingApprovals"
        | "pendingClarifications"
        | "pendingSecrets"
        | "statusMessage"
        | "statusKind"
      >
    | undefined,
): ChatMessageProjectionOptions | undefined {
  if (!runtime?.activeAssistantId) return undefined;
  if (runtime.interrupted) {
    return {
      activeAssistantId: runtime.activeAssistantId,
      interrupted: true,
    };
  }
  if (runtime.streamStatus !== "streaming" && runtime.streamStatus !== "connecting") {
    return undefined;
  }
  const hasActiveBlocker =
    "pendingApprovals" in runtime
      ? runtime.pendingApprovals.some((item) => !item.expired) ||
        (runtime.pendingClarifications?.length ?? 0) > 0 ||
        (runtime.pendingSecrets?.length ?? 0) > 0
      : Boolean(runtime.hasActiveBlocker);
  return {
    activeAssistantId: runtime.activeAssistantId,
    interrupted: false,
    hasActiveBlocker,
    statusMessage: runtime.statusMessage,
    statusKind: runtime.statusKind,
  };
}

export function isInterruptedActiveAssistant(
  msg: HermesUIMessage,
  options?: ChatMessageProjectionOptions,
): boolean {
  return Boolean(
    msg.role === "assistant" &&
      msg.status === "streaming" &&
      options?.interrupted === true &&
      options.activeAssistantId &&
      msg.id === options.activeAssistantId,
  );
}

/**
 * Display-only fallback progress block for an active streaming assistant whose
 * canonical parts temporarily normalize to empty (e.g. provider_wait cleared by
 * an empty thinking.delta or status.update ready, or right after message.start).
 * Never mutates canonical parts and never fires on settled/interrupted/blocked/queued turns.
 */
export function resolveActiveAssistantFallbackBlocks(
  msg: HermesUIMessage,
  blocks: AssistantTurnBlock[] | undefined,
  hasVisiblePayload: boolean,
  options?: ChatMessageProjectionOptions,
): AssistantTurnBlock[] | undefined {
  if (blocks?.length || hasVisiblePayload) return blocks;
  const eligible = Boolean(
    msg.role === "assistant" &&
      msg.status === "streaming" &&
      options?.activeAssistantId &&
      msg.id === options.activeAssistantId &&
      !options.interrupted &&
      !options.hasActiveBlocker &&
      msg.metadata?.promptQueued !== true,
  );
  if (!eligible) return blocks;
  const statusKind = options?.statusKind;
  const trimmedStatus =
    statusKind && NON_PROGRESS_STATUS_KINDS.has(statusKind)
      ? ""
      : options?.statusMessage?.trim() ?? "";
  return [{ type: "progress", text: trimmedStatus || ACTIVE_ASSISTANT_FALLBACK_PROGRESS }];
}
