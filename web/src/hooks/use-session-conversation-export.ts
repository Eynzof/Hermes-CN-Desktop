import { useCallback, useEffect, useRef, useState } from "react";
import type { SessionDetail, SessionSummary } from "@hermes/protocol";
import {
  exportSessionConversation,
  type ConversationExportFormat,
  type ConversationExportOutcome,
} from "@/lib/session-conversation-export";

export interface UseSessionConversationExportInput {
  sessionId?: string | null;
  ownerProfile: string;
  title: string;
  sessionData?: SessionDetail | null;
  sessionSummary?: SessionSummary | null;
  onOutcome?: (outcome: ConversationExportOutcome, format: ConversationExportFormat) => void;
  onError?: (message: string, format: ConversationExportFormat) => void;
}

export function useSessionConversationExport({
  sessionId,
  ownerProfile,
  title,
  sessionData,
  sessionSummary,
  onOutcome,
  onError,
}: UseSessionConversationExportInput) {
  const [busyFormat, setBusyFormat] = useState<ConversationExportFormat | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  // Abort any in-flight export whenever the user navigates to another session or profile.
  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setBusyFormat(null);
  }, [ownerProfile, sessionId]);

  const exportFormat = useCallback(
    async (format: ConversationExportFormat) => {
      const cleanId = sessionId?.trim();
      if (!cleanId || busyFormat !== null || abortRef.current !== null) return;

      const controller = new AbortController();
      abortRef.current = controller;
      setBusyFormat(format);

      try {
        const outcome = await exportSessionConversation({
          sessionId: cleanId,
          ownerProfile,
          title,
          session: sessionData ?? sessionSummary,
          format,
          signal: controller.signal,
        });
        if (!mountedRef.current || controller.signal.aborted) return;
        onOutcome?.(outcome, format);
      } catch (error) {
        if (
          !mountedRef.current ||
          controller.signal.aborted ||
          (error instanceof DOMException && error.name === "AbortError")
        ) {
          return;
        }
        const message =
          error instanceof Error && error.message.trim()
            ? error.message.trim()
            : "导出对话失败，请稍后重试。";
        onError?.(message, format);
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          if (mountedRef.current) {
            setBusyFormat(null);
          }
        }
      }
    },
    [busyFormat, onError, onOutcome, ownerProfile, sessionData, sessionId, sessionSummary, title],
  );

  return {
    busyFormat,
    exportFormat,
  };
}
