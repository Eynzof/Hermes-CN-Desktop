import { useEffect, useMemo, useRef, useState } from "react";
import type { ChatMessage } from "@/components/chat/chat-types";
import type { StreamStatus } from "@/stores/chat";
import type { BlobMotionState } from "./blob-avatar";

export function hasRunningToolInMessage(message: ChatMessage | undefined): boolean {
  if (!message) return false;
  if (message.tools?.some((tool) => tool.status === "running")) return true;
  if (message.blocks?.some((block) => block.type === "tool" && block.tool.status === "running")) {
    return true;
  }
  return false;
}

export interface ChatBlobMotionInput {
  sessionKey: string | undefined;
  streamStatus: StreamStatus;
  busy: boolean;
  hasAttention: boolean;
  messages: readonly ChatMessage[];
}

/**
 * 推导当前对话顶栏 Bot 身份胶囊（L3）的活球语义态：
 * attention > error > done (one-shot 520ms) > tool / thinking > idle。
 */
export function useChatBlobMotionState({
  sessionKey,
  streamStatus,
  busy,
  hasAttention,
  messages,
}: ChatBlobMotionInput): BlobMotionState {
  const [doneHop, setDoneHop] = useState(false);
  const prevRef = useRef<{ sessionKey: string | undefined; busy: boolean }>({
    sessionKey,
    busy,
  });

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { sessionKey, busy };
    if (prev.sessionKey !== sessionKey) {
      setDoneHop(false);
      return;
    }
    if (
      prev.busy &&
      !busy &&
      streamStatus === "complete" &&
      (typeof document === "undefined" || !document.hidden)
    ) {
      setDoneHop(true);
      const timer = window.setTimeout(() => setDoneHop(false), 520);
      return () => window.clearTimeout(timer);
    }
  }, [busy, sessionKey, streamStatus]);

  const hasRunningTool = useMemo(() => {
    if (!busy) return false;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const msg = messages[i]!;
      if (msg.role !== "assistant") continue;
      if (hasRunningToolInMessage(msg)) return true;
      if (msg.status === "streaming") return false;
    }
    return false;
  }, [busy, messages]);

  if (hasAttention) return "attention";
  if (streamStatus === "error") return "error";
  if (doneHop) return "done";
  if (busy) return hasRunningTool ? "tool" : "thinking";
  return "idle";
}
