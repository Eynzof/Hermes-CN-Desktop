import { useCallback, useEffect, useState } from "react";
import { useSetAtom } from "jotai";
import { useQueryClient } from "@tanstack/react-query";
import type { SessionUndoResult } from "@hermes/protocol";
import { appendNoticeAtom, resetChatSessionAtom } from "@/stores/chat";
import { invalidateSessionListQueries } from "@/lib/session-query-sync";
import {
  executeRollbackSlashCommand,
  formatChangedFilesSummary,
} from "@/lib/rollback-slash";

export interface OpenCheckpointDrawerOptions {
  focusHash?: string;
  highlightFiles?: string[];
}

export interface UseCheckpointDrawerStateOptions {
  taskId?: string;
  restSessionId?: string;
  ownerProfile?: string | null;
  busy?: boolean;
  ensureGatewaySession: () => Promise<string>;
  closeSession?: (sessionId: string) => Promise<void>;
  resumeSession?: (persistentSessionId: string, ownerProfile?: string | null) => Promise<string>;
  /** Called immediately before opening checkpoints (e.g. to dismiss PreviewRail mutually exclusively). */
  onBeforeOpen?: () => void;
}

export function useCheckpointDrawerState({
  taskId,
  restSessionId,
  ownerProfile,
  busy = false,
  ensureGatewaySession,
  closeSession,
  resumeSession,
  onBeforeOpen,
}: UseCheckpointDrawerStateOptions) {
  const queryClient = useQueryClient();
  const appendNotice = useSetAtom(appendNoticeAtom);
  const resetChatSession = useSetAtom(resetChatSessionAtom);

  const [isOpen, setIsOpen] = useState(false);
  const [targetHash, setTargetHash] = useState<string | null>(null);
  const [highlightFiles, setHighlightFiles] = useState<string[]>([]);

  useEffect(() => {
    setIsOpen(false);
    setTargetHash(null);
    setHighlightFiles([]);
  }, [taskId]);

  const open = useCallback(
    (opts?: OpenCheckpointDrawerOptions) => {
      onBeforeOpen?.();
      setTargetHash(opts?.focusHash?.trim() || null);
      setHighlightFiles(opts?.highlightFiles?.filter(Boolean) ?? []);
      setIsOpen(true);
    },
    [onBeforeOpen],
  );

  const close = useCallback(() => {
    setIsOpen(false);
  }, []);

  const toggle = useCallback(() => {
    if (isOpen) {
      setIsOpen(false);
      return;
    }
    onBeforeOpen?.();
    setTargetHash(null);
    setHighlightFiles([]);
    setIsOpen(true);
  }, [isOpen, onBeforeOpen]);

  const recycleGatewaySession = useCallback(
    async (staleSessionId: string): Promise<string | null> => {
      if (busy || !restSessionId || !closeSession || !resumeSession) return null;
      await closeSession(staleSessionId);
      const freshSessionId = await resumeSession(restSessionId, ownerProfile);
      void queryClient.invalidateQueries({ queryKey: ["session-messages"] });
      return freshSessionId;
    },
    [busy, closeSession, ownerProfile, queryClient, restSessionId, resumeSession],
  );

  const handleHistoryRewound = useCallback(
    async (sessionId: string) => {
      resetChatSession(sessionId);
      await queryClient.invalidateQueries({ queryKey: ["session-messages"] });
      void invalidateSessionListQueries(queryClient);
    },
    [queryClient, resetChatSession],
  );

  const runSlash = useCallback(
    async (arg: string) => {
      await executeRollbackSlashCommand({
        arg,
        ownerProfile,
        fallbackSessionId: taskId ?? "",
        ensureGatewaySession,
        openDrawer: open,
        appendNotice,
        onHistoryRewound: handleHistoryRewound,
      });
    },
    [appendNotice, ensureGatewaySession, handleHistoryRewound, open, ownerProfile, taskId],
  );

  const reportUndoResult = useCallback(
    (sessionId: string, result: SessionUndoResult, requestedTurns: number) => {
      if (result.removed <= 0) {
        appendNotice({
          sessionId,
          text: "当前没有可撤回的对话轮次。",
          level: "system",
        });
        return;
      }
      const changedFiles = result.undo_hint?.files ?? [];
      const fileSummary = formatChangedFilesSummary(changedFiles, 3);
      appendNotice({
        sessionId,
        text: fileSummary
          ? `已撤回最近 ${result.turns ?? requestedTurns} 轮对话（涉及已改动文件：${fileSummary}）。`
          : `已撤回最近 ${result.turns ?? requestedTurns} 轮对话。`,
        level: "system",
        ...(changedFiles.length > 0
          ? {
              action: {
                kind: "open_checkpoints" as const,
                label: "查看 / 恢复文件 →",
                files: changedFiles,
              },
            }
          : {}),
      });
    },
    [appendNotice],
  );

  return {
    isOpen,
    targetHash,
    highlightFiles,
    open,
    close,
    toggle,
    recycleGatewaySession,
    handleHistoryRewound,
    runSlash,
    reportUndoResult,
  };
}
