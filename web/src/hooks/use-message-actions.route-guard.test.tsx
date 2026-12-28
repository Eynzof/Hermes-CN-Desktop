// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import type { PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/components/chat/chat-types";
import { RouteUnconfirmedError } from "@/lib/session-route";
import { useMessageActions } from "./use-message-actions";

const rollbackMocks = vi.hoisted(() => ({
  findTurnRollbackCheckpoint: vi.fn(),
  requestRollbackRestore: vi.fn(),
}));

vi.mock("@/lib/rollback-rpc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rollback-rpc")>();
  return {
    ...actual,
    findTurnRollbackCheckpoint: rollbackMocks.findTurnRollbackCheckpoint,
    requestRollbackRestore: rollbackMocks.requestRollbackRestore,
  };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const messages: ChatMessage[] = [
  { id: "u1", rowId: 101, role: "user", text: "第一问", createdAt: 1 },
  { id: "a1", rowId: 102, role: "assistant", text: "第一答", createdAt: 2 },
];

describe("useMessageActions fail-closed route confirmation (H192 P0-2)", () => {
  it("blocks editAndResend, regenerate, and rewindToMessage BEFORE checkpoint restore or any gateway write when route is unconfirmed", async () => {
    const store = createStore();
    const queryClient = new QueryClient();
    const wrapper = ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={queryClient}>
        <Provider store={store}>
          <MemoryRouter>{children}</MemoryRouter>
        </Provider>
      </QueryClientProvider>
    );

    const gateway = {
      isCanonicalGateway: true,
      hasRouteGuard: () => true,
      editSessionMessage: vi.fn(),
      regenerateSessionMessage: vi.fn(),
      undoSessionTurns: vi.fn(),
      branchSessionAtMessage: vi.fn(),
      createBranchSession: vi.fn(),
      closeSession: vi.fn(),
      resumeSession: vi.fn(),
    };

    const confirmRouteForWrite = vi.fn().mockRejectedValue(
      new RouteUnconfirmedError("当前对话模型尚未确认"),
    );
    const confirmRewind = vi.fn().mockResolvedValue({
      confirmed: true,
      restoreFiles: true,
      keepOriginal: false,
    });
    rollbackMocks.findTurnRollbackCheckpoint.mockResolvedValue({
      checkpointId: "cp-1",
      changedFiles: ["src/app.ts"],
    });

    const { result } = renderHook(
      () =>
        useMessageActions({
          taskId: "sess-1",
          restSessionId: "sess-1",
          ownerProfile: "chief",
          expectedRouteToken: undefined,
          messages,
          gateway: gateway as never,
          ensureGatewaySession: vi.fn().mockResolvedValue("gw-1"),
          confirmRouteForWrite,
          confirmRewind,
        }),
      { wrapper },
    );

    const basePlan = {
      canEdit: true,
      editTruncatesMessages: 1,
      canRegenerate: true,
      regenerateIsLastTurn: true,
      regenerateSourceUser: messages[0],
      regenerateDiscardsTurns: 0,
      canFork: true,
      canRewind: true,
      rewindRole: "user" as const,
      rewindTurns: 1,
      rewindKeepsCurrentTurn: false,
      rewindTargetUser: messages[0],
      rewindLabel: "撤销",
      userOrdinal: 0,
    };

    // 1. editAndResend -> aborts before checkpoint restore & editSessionMessage.
    let ok = true;
    await act(async () => {
      ok = await result.current.editAndResend(messages[0]!, "修改后的问题", basePlan);
    });
    expect(ok).toBe(false);
    expect(rollbackMocks.requestRollbackRestore).not.toHaveBeenCalled();
    expect(gateway.editSessionMessage).not.toHaveBeenCalled();

    // 2. regenerate -> aborts before checkpoint restore & regenerateSessionMessage.
    await act(async () => {
      ok = await result.current.regenerate(messages[1]!, basePlan);
    });
    expect(ok).toBe(false);
    expect(rollbackMocks.requestRollbackRestore).not.toHaveBeenCalled();
    expect(gateway.regenerateSessionMessage).not.toHaveBeenCalled();

    // 3. rewindToMessage -> aborts before checkpoint restore & undoSessionTurns.
    await act(async () => {
      ok = await result.current.rewindToMessage(messages[0]!, basePlan);
    });
    expect(ok).toBe(false);
    expect(rollbackMocks.requestRollbackRestore).not.toHaveBeenCalled();
    expect(gateway.undoSessionTurns).not.toHaveBeenCalled();
    expect(confirmRouteForWrite).toHaveBeenCalledTimes(3);
  });
});
