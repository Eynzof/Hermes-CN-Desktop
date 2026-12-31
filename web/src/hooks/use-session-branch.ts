import { useCallback, useState } from "react";
import { useSetAtom, useStore } from "jotai";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import type { SessionSummary, SessionsResponse } from "@hermes/protocol";
import { chatRuntimeBySessionAtom } from "@/stores/chat";
import { activeSessionIdAtom } from "@/stores/ui";
import { useGateway } from "@/hooks/use-gateway";
import { fetchSessionMessages } from "@/hooks/use-sessions";
import { sessionBranchMessages, withOptimisticBranch } from "@/lib/session-branch";
import { resolveGatewaySessionId } from "@/lib/session-map";
import { rememberSessionWorkspace } from "@/lib/workspaces";
import { gatewaySessionMatchesProfile, launchProfile, sessionRoute } from "@/lib/session-profile";

export interface UseSessionBranch {
  branchSession: (session: SessionSummary) => Promise<string | null>;
  branchingSessionId: string | null;
  error: string;
  clearError: () => void;
}

export function useSessionBranch(): UseSessionBranch {
  const store = useStore();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const setActiveSessionId = useSetAtom(activeSessionIdAtom);
  const { createBranchSession } = useGateway();
  const [branchingSessionId, setBranchingSessionId] = useState<string | null>(null);
  const [error, setError] = useState("");

  const clearError = useCallback(() => setError(""), []);

  const branchSession = useCallback(async (session: SessionSummary): Promise<string | null> => {
    if (branchingSessionId) return null;
    setBranchingSessionId(session.id);
    setError("");

    try {
      // 分叉留在原对话的档案里，拉取历史与写回列表都显式带同一个档案归属。
      const owner = session.profile ?? launchProfile();
      let messages = [] as ReturnType<typeof sessionBranchMessages>;
      let fetchError: unknown;
      try {
        const response = await fetchSessionMessages(session.id, undefined, owner);
        messages = sessionBranchMessages(response);
      } catch (err) {
        fetchError = err;
      }
      if (messages.length === 0) {
        const runtimes = store.get(chatRuntimeBySessionAtom);
        const mappedGwId = resolveGatewaySessionId(
          session.id,
          (gid) => gatewaySessionMatchesProfile(gid, owner),
        );
        const liveMessages =
          (mappedGwId ? runtimes[mappedGwId]?.messages : undefined) ??
          (gatewaySessionMatchesProfile(session.id, owner) ? runtimes[session.id]?.messages : undefined);
        if (liveMessages?.length) {
          messages = sessionBranchMessages({
            session_id: session.id,
            messages: [],
            ui_messages: liveMessages,
          });
        }
      }
      if (messages.length === 0) {
        if (fetchError) throw fetchError;
        throw new Error("当前对话还没有内容，无法分叉");
      }

      const created = await createBranchSession({
        parentSessionId: session.id,
        cwd: session.cwd,
        messages,
        profile: owner,
      });
      const startedAt = Date.now() / 1000;
      const preview = messages.find((message) => message.role === "user")?.content;
      const branch: SessionSummary = {
        id: created.storedSessionId,
        parent_session_id: session.id,
        source: "desktop",
        user_id: session.user_id,
        model: session.model,
        title: "草稿：分叉",
        preview,
        cwd: session.cwd,
        started_at: startedAt,
        ended_at: null,
        end_reason: null,
        message_count: messages.length,
        input_tokens: 0,
        output_tokens: 0,
        estimated_cost_usd: null,
        is_active: false,
        profile: owner,
      };

      queryClient.setQueriesData<SessionsResponse>({ queryKey: ["sessions", owner] }, (data) =>
        withOptimisticBranch(data, branch),
      );
      if (session.cwd) {
        rememberSessionWorkspace(created.storedSessionId, session.cwd, owner);
      }
      setActiveSessionId(created.storedSessionId);
      navigate(sessionRoute(created.storedSessionId, owner));
      return created.storedSessionId;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "分叉对话失败");
      return null;
    } finally {
      setBranchingSessionId(null);
    }
  }, [
    branchingSessionId,
    createBranchSession,
    navigate,
    queryClient,
    setActiveSessionId,
    store,
  ]);

  return {
    branchSession,
    branchingSessionId,
    error,
    clearError,
  };
}
