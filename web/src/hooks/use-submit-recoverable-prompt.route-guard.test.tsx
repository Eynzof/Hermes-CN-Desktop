// @vitest-environment jsdom
import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComposerAttachment } from "@/components/chat/composer-types";
import { pausedDeliveriesAtom } from "@/stores/paused-deliveries";
import { gatewayAuthority } from "@/lib/connection-scope";
import { PausedDeliveryBanner } from "@/components/chat/paused-delivery-banner";
import { RouteMismatchBanner } from "@/components/chat/route-guard-banners";
import { GatewayRpcError } from "@/lib/gateway-client";
import { RouteMismatchError, RouteUnconfirmedError } from "@/lib/session-route";
import { enqueueQueuedPrompt, removeQueuedPrompt, useQueuedPrompts } from "@/stores/composer-queue";
import { chatRuntimeBySessionAtom } from "@/stores/chat";
import { createEmptyChatRuntime } from "@/stores/chat-runtime/types";
import { promptNoticesAtom } from "@/stores/prompt-recovery";
import {
  consumePendingRouteSubmission,
  readRouteMismatch,
  readSessionRouteFromStore,
  recordSessionRouteAtom,
  routeMismatchByKeyAtom,
  setRouteMismatchAtom,
} from "@/stores/session-route";
import { activeProfileAtom } from "@/stores/ui";
import { useRouteMismatchRecovery } from "./use-route-mismatch-recovery";
import { useSubmitRecoverablePrompt } from "./use-submit-recoverable-prompt";

const clearPaused = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("@/lib/gateway-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gateway-client")>();
  return {
    ...actual,
    getGatewayClient: () => ({
      clearPaused,
      isCanonicalGateway: true,
      supportsRouteGuard: true,
      hasCapability: (name: string) => name === "route-guard-v1",
      request: vi.fn().mockResolvedValue({}),
      on: () => () => {},
    }),
  };
});

afterEach(() => {
  cleanup();
  clearPaused.mockClear();
  vi.restoreAllMocks();
});

function createGatewayMock(overrides: Record<string, unknown> = {}) {
  return {
    beginPrompt: vi.fn(),
    failPrompt: vi.fn(),
    sendPrompt: vi.fn().mockResolvedValue(undefined),
    setSessionModel: vi.fn().mockResolvedValue({}),
    setSessionReasoningEffort: vi.fn().mockResolvedValue(undefined),
    dispatchCommand: vi.fn().mockResolvedValue({ type: "none" }),
    attachImage: vi.fn(),
    attachImageBytes: vi.fn(),
    attachFile: vi.fn().mockResolvedValue({
      attached: true,
      path: "/tmp/spec.md",
      name: "spec.md",
      display_name: "spec.md",
      size: 12,
    }),
    detectDroppedPath: vi.fn().mockResolvedValue({ kind: "file" }),
    ...overrides,
  };
}

describe("useSubmitRecoverablePrompt & useRouteMismatchRecovery (H192)", () => {
  it("never calls reverse setSessionModel on existing/queued/retry sends and forwards expectedRoute + profile", async () => {
    const store = createStore();
    store.set(activeProfileAtom, "cfo");
    const gw = createGatewayMock();
    const wrapper = ({ children }: PropsWithChildren) => <Provider store={store}>{children}</Provider>;

    const { result } = renderHook(() => useSubmitRecoverablePrompt(gw as never), { wrapper });

    await act(async () => {
      await result.current(
        {
          kind: "existing",
          sessionId: "sess-1",
          persistentId: "sess-1",
          ownerProfile: "cfo",
          queued: true,
          expectedRoute: "rt1:11111111111111111111111111111111",
          expectedSelection: { model: "qwen3:32b", provider: "custom:strata" },
          defaultModel: { model: "stale-default", provider: "openai" },
          connect: async () => "gw-1",
        },
        {
          text: "queued prompt",
          attachments: [],
          modelSelection: { model: "stale-queued-model", provider: "openai" },
        },
        { updateAttachment: vi.fn() },
      );
    });

    // Zero reverse setSessionModel calls!
    expect(gw.setSessionModel).not.toHaveBeenCalled();
    expect(gw.sendPrompt).toHaveBeenCalledWith(
      "gw-1",
      "queued prompt",
      expect.objectContaining({
        expectedRoute: "rt1:11111111111111111111111111111111",
        profile: "cfo",
      }),
    );
  });

  it("handles 4009 route_mismatch fail-closed: syncs Composer route, preserves draft+attachments, never auto-resends, and supports 2-button recovery", async () => {
    const store = createStore();
    store.set(activeProfileAtom, "chief");
    const actualRoute = {
      model: "gpt-5.4",
      provider: "openai",
      source: "profile_default" as const,
      revision: 9,
      token: "rt1:22222222222222222222222222222222",
      pending: null,
      conflict: null,
    };
    const gw = createGatewayMock({
      beginPrompt: vi.fn((sid: string, _text: string, submittedAt: number) => {
        store.set(chatRuntimeBySessionAtom, (prev) => ({
          ...prev,
          [sid]: {
            ...createEmptyChatRuntime(submittedAt),
            streamStatus: "streaming",
            localPromptCount: 1,
            messages: [
              { id: `live-user-${submittedAt}`, sessionId: sid, role: "user", createdAt: submittedAt, status: "complete", parts: [{ type: "text", text: "draft text" }] },
              { id: `live-assistant-${submittedAt}`, sessionId: sid, role: "assistant", createdAt: submittedAt, status: "streaming", parts: [] },
            ],
          },
        }));
      }),
      sendPrompt: vi.fn().mockRejectedValueOnce(
        new GatewayRpcError(4009, "route_mismatch", {
          reason: "route_mismatch",
          admitted: false,
          expected_route: "rt1:11111111111111111111111111111111",
          actual_token: actualRoute.token,
          actual_model: actualRoute.model,
          actual_provider: actualRoute.provider,
          actual_source: actualRoute.source,
          actual_revision: actualRoute.revision,
          route: actualRoute,
        }),
      ),
    });

    const wrapper = ({ children }: PropsWithChildren) => <Provider store={store}>{children}</Provider>;
    const { result } = renderHook(() => useSubmitRecoverablePrompt(gw as never), { wrapper });

    const attachment: ComposerAttachment = {
      id: "att-1",
      kind: "file",
      name: "spec.md",
      source: "path",
      path: "/tmp/spec.md",
      status: "ready",
    };

    await act(async () => {
      await result.current(
        {
          kind: "existing",
          sessionId: "sess-4009",
          persistentId: "sess-4009",
          ownerProfile: "chief",
          expectedRoute: "rt1:11111111111111111111111111111111",
          expectedSelection: { model: "qwen3:32b", provider: "custom:strata" },
          connect: async () => "gw-4009",
        },
        { text: "important draft", attachments: [attachment] },
        { updateAttachment: vi.fn() },
      );
    });

    // 1. Syncs mismatch state without calling failPrompt, showing unsent notice, or auto-resending.
    await waitFor(() =>
      expect(readRouteMismatch(store.get(routeMismatchByKeyAtom), "chief", ["sess-4009"])).not.toBeNull(),
    );
    expect(gw.sendPrompt).toHaveBeenCalledTimes(1);
    expect(gw.failPrompt).not.toHaveBeenCalled();
    expect(Object.keys(store.get(promptNoticesAtom))).toHaveLength(0);

    // 2. Unadmitted optimistic bubbles removed and stream reset to idle.
    expect(store.get(chatRuntimeBySessionAtom)["gw-4009"]?.messages).toEqual([]);
    expect(store.get(chatRuntimeBySessionAtom)["gw-4009"]?.streamStatus).toBe("idle");

    // 3. Authoritative route synced immediately to actualRoute.
    expect(
      readSessionRouteFromStore(store, "chief", ["gw-4009", "sess-4009"])?.route,
    ).toEqual(actualRoute);

    // 4. Mismatch state preserves full draft + attachments.
    const activeMismatch = readRouteMismatch(store.get(routeMismatchByKeyAtom), "chief", ["sess-4009"]);
    expect(activeMismatch).toMatchObject({
      expectedModel: "qwen3:32b",
      expectedProvider: "custom:strata",
      actualRoute,
      draft: { text: "important draft", attachments: [attachment] },
      actionKind: "send",
    });

    // 5. Test 2-button recovery hook: auto-restores draft, then Button A switches via confirmSessionModel & resends.
    const onRestoreDraft = vi.fn();
    const onClearDraft = vi.fn();
    const submitPayload = vi.fn().mockResolvedValue(undefined);
    const switchedRoute = {
      model: "qwen3:32b",
      provider: "custom:strata",
      source: "session_pick" as const,
      revision: 10,
      token: "rt1:33333333333333333333333333333333",
      pending: null,
      conflict: null,
    };
    const setSessionModel = vi.fn().mockResolvedValue({
      key: "model",
      value: "qwen3:32b",
      route: switchedRoute,
    });

    const recovery = renderHook(
      () =>
        useRouteMismatchRecovery({
          ownerProfile: "chief",
          taskId: "sess-4009",
          restSessionId: "sess-4009",
          runtimeSessionId: "gw-4009",
          queueKey: "chief:sess-4009",
          enabledSkillNames: [],
          ensureGatewaySession: async () => "gw-4009",
          setSessionModel,
          confirmModel: vi.fn().mockResolvedValue(true),
          submitPayload,
          editSessionMessage: vi.fn(),
          regenerateSessionMessage: vi.fn(),
          getSessionUsage: vi.fn().mockResolvedValue({}),
          setSessionUsage: vi.fn(),
          onRestoreDraft,
          onClearDraft,
        }),
      { wrapper },
    );

    await waitFor(() =>
      expect(onRestoreDraft).toHaveBeenCalledWith({
        text: "important draft",
        attachments: [attachment],
      }),
    );

    // Button A: switch to expected model (qwen3:32b) and resend with new token.
    await act(async () => {
      await recovery.result.current.switchAndSend();
    });

    expect(setSessionModel).toHaveBeenCalledWith("gw-4009", "qwen3:32b", "custom:strata", undefined, "chief");
    expect(submitPayload).toHaveBeenCalledWith(
      expect.objectContaining({ text: "important draft", attachments: [attachment] }),
      undefined,
      expect.objectContaining({ expectedRoute: "rt1:33333333333333333333333333333333" }),
    );
    expect(onClearDraft).toHaveBeenCalledTimes(1);
    expect(recovery.result.current.mismatch).toBeNull();
  });

  it("supports Button B recovery: sending directly with Core's actual route token without mutating model", async () => {
    const store = createStore();
    store.set(activeProfileAtom, "chief");
    const wrapper = ({ children }: PropsWithChildren) => <Provider store={store}>{children}</Provider>;
    const actualRoute = {
      model: "gpt-5.4",
      provider: "openai",
      source: "profile_default" as const,
      revision: 9,
      token: "rt1:44444444444444444444444444444444",
      pending: null,
      conflict: null,
    };
    const setSessionModel = vi.fn();
    const submitPayload = vi.fn().mockResolvedValue(undefined);
    const onClearDraft = vi.fn();

    store.set(routeMismatchByKeyAtom, {
      '["chief","sess-b"]': {
        profile: "chief",
        sessionId: "sess-b",
        expectedModel: "old-m",
        actualRoute,
        draft: { text: "send with actual", attachments: [] },
        actionKind: "send",
        createdAt: Date.now(),
      },
    });

    const recovery = renderHook(
      () =>
        useRouteMismatchRecovery({
          ownerProfile: "chief",
          taskId: "sess-b",
          restSessionId: "sess-b",
          runtimeSessionId: "gw-b",
          queueKey: "chief:sess-b",
          enabledSkillNames: [],
          ensureGatewaySession: async () => "gw-b",
          setSessionModel,
          confirmModel: vi.fn().mockResolvedValue(true),
          submitPayload,
          editSessionMessage: vi.fn(),
          regenerateSessionMessage: vi.fn(),
          getSessionUsage: vi.fn().mockResolvedValue({}),
          setSessionUsage: vi.fn(),
          onRestoreDraft: vi.fn(),
          onClearDraft,
        }),
      { wrapper },
    );

    await act(async () => {
      await recovery.result.current.useActualAndSend();
    });

    expect(setSessionModel).not.toHaveBeenCalled();
    expect(submitPayload).toHaveBeenCalledWith(
      expect.objectContaining({ text: "send with actual" }),
      undefined,
      expect.objectContaining({ expectedRoute: "rt1:44444444444444444444444444444444" }),
    );
    expect(onClearDraft).toHaveBeenCalledTimes(1);
    expect(recovery.result.current.mismatch).toBeNull();
  });

  it("rejects queued drain attempts with RouteMismatchError so queue entries stay intact until user resolves", async () => {
    const store = createStore();
    store.set(activeProfileAtom, "chief");
    const wrapper = ({ children }: PropsWithChildren) => <Provider store={store}>{children}</Provider>;
    const gw = createGatewayMock({
      sendPrompt: vi.fn().mockRejectedValueOnce(
        new GatewayRpcError(4009, "route_mismatch", {
          reason: "route_mismatch",
          expected_route: "rt1:11111111111111111111111111111111",
          actual_token: "rt1:55555555555555555555555555555555",
          actual_model: "gpt-5.4",
          actual_provider: "openai",
          actual_source: "profile_default",
          actual_revision: 12,
        }),
      ),
    });

    const { result } = renderHook(() => useSubmitRecoverablePrompt(gw as never), { wrapper });
    await expect(
      result.current(
        {
          kind: "existing",
          sessionId: "sess-q4009",
          persistentId: "sess-q4009",
          ownerProfile: "chief",
          queued: true,
          queuedEntryId: "q-1",
          expectedRoute: "rt1:11111111111111111111111111111111",
          connect: async () => "gw-q4009",
        },
        { text: "queued 4009", attachments: [] },
        { updateAttachment: vi.fn() },
      ),
    ).rejects.toBeInstanceOf(RouteMismatchError);
  });

  it("acknowledges a restored unknown admission only for the visible profile and session", async () => {
    const store = createStore();
    const owner = { ...gatewayAuthority(), profile_id: "work", session_id: "shared" };
    const notice = { owner, submission_id: "input", created_at: 10, version: 2, paused: "unknown" as const };
    store.set(pausedDeliveriesAtom, [
      { ...notice, owner: { ...owner, profile_id: "other" } },
      { ...notice, owner: { ...owner, principal: "another" } },
      { ...notice, owner: { ...owner, session_id: "other" } },
      notice,
    ]);
    const submit = vi.fn();
    function View() {
      const recovery = useRouteMismatchRecovery({
        ownerProfile: "work", runtimeSessionId: "shared", queueKey: null, enabledSkillNames: [],
        ensureGatewaySession: async () => "shared", setSessionModel: vi.fn(), confirmModel: vi.fn(),
        submitPayload: submit, editSessionMessage: submit, regenerateSessionMessage: submit,
        getSessionUsage: vi.fn(), setSessionUsage: vi.fn(), onRestoreDraft: vi.fn(), onClearDraft: vi.fn(),
      });
      return recovery.paused && <PausedDeliveryBanner notice={recovery.paused} onDismiss={recovery.clearPaused} />;
    }
    render(<Provider store={store}><View /></Provider>);
    expect(screen.getByRole("alert").textContent).toContain("执行结果未知");
    clearPaused.mockRejectedValueOnce(new Error("busy"));
    const click = () => screen.getByRole("button", { name: "已核对，清除本地记录" }).click();
    await act(async () => click());
    expect(screen.getByRole("alert").textContent).toContain("清除失败");
    await act(async () => click());
    expect(clearPaused.mock.calls).toEqual([[notice], [notice]]);
    expect(submit).not.toHaveBeenCalled();
  });

  it("P1-2: preserves rewindCompleted on edit 4009 (skipRewind:true, awaits before clearing) and routes /retry 4009 to RouteMismatchBanner", async () => {
    const store = createStore();
    store.set(activeProfileAtom, "chief");
    const wrapper = ({ children }: PropsWithChildren) => <Provider store={store}>{children}</Provider>;
    const actualRoute = {
      model: "gpt-5.4",
      provider: "openai",
      source: "profile_default" as const,
      revision: 11,
      token: "rt1:66666666666666666666666666666666",
      pending: null,
      conflict: null,
    };

    const pause = {
      owner: { ...gatewayAuthority(), profile_id: "chief", session_id: "gw-post-rw" },
      version: 2, created_at: 1000, submission_id: "post-rw", paused: "route_mismatch" as const, rewind_confirmed: true,
    };
    store.set(pausedDeliveriesAtom, [pause]);
    store.set(routeMismatchByKeyAtom, {
      '["chief","sess-post-rw"]': {
        submissionId: pause.submission_id,
        profile: "chief",
        sessionId: "sess-post-rw",
        expectedModel: "old-m",
        actualRoute,
        actionKind: "edit",
        rewindCompleted: true,
        submittedText: "edited prompt after rewind",
        editParams: { rowId: 203, text: "edited prompt after rewind" },
        createdAt: 1001,
      },
    });

    let resolveEdit!: () => void;
    const editSessionMessage = vi
      .fn()
      .mockRejectedValueOnce(new Error("transient network error"))
      .mockImplementationOnce(() => new Promise<void>((done) => { resolveEdit = done; }));
    const regenerateSessionMessage = vi.fn().mockRejectedValueOnce(
      new GatewayRpcError(4009, "route_mismatch", {
        reason: "route_mismatch",
        expected_route: "rt1:11111111111111111111111111111111",
        actual_token: actualRoute.token,
        actual_model: actualRoute.model,
        actual_provider: actualRoute.provider,
        actual_source: actualRoute.source,
        actual_revision: actualRoute.revision,
        route: actualRoute,
      }),
    );

    const recovery = renderHook(
      () =>
        useRouteMismatchRecovery({
          ownerProfile: "chief",
          taskId: "sess-post-rw",
          restSessionId: "sess-post-rw",
          runtimeSessionId: "gw-post-rw",
          queueKey: "chief:sess-post-rw",
          enabledSkillNames: [],
          ensureGatewaySession: async () => "gw-post-rw",
          setSessionModel: vi.fn(),
          confirmModel: vi.fn().mockResolvedValue(true),
          submitPayload: vi.fn(),
          editSessionMessage,
          regenerateSessionMessage,
          getSessionUsage: vi.fn().mockResolvedValue({}),
          setSessionUsage: vi.fn(),
          onRestoreDraft: vi.fn(),
          onClearDraft: vi.fn(),
        }),
      { wrapper },
    );

    // 1. If retry fails, banner MUST stay visible (never cleared prematurely).
    await act(async () => {
      await recovery.result.current.useActualAndSend();
    });
    expect(editSessionMessage).toHaveBeenNthCalledWith(
      1,
      "gw-post-rw",
      expect.objectContaining({
        rowId: 203,
        text: "edited prompt after rewind",
        expectedRoute: actualRoute.token,
        skipRewind: true,
        profile: "chief",
      }),
    );
    expect(recovery.result.current.mismatch).not.toBeNull();
    expect(recovery.result.current.error).toContain("transient network error");
    expect(clearPaused).not.toHaveBeenCalled();

    // 2. While second retry is still in flight, banner remains until awaited promise resolves.
    let pendingRun!: Promise<void>;
    act(() => {
      pendingRun = recovery.result.current.useActualAndSend();
    });
    await waitFor(() => expect(editSessionMessage).toHaveBeenCalledTimes(2));
    expect(recovery.result.current.mismatch).not.toBeNull();
    await act(async () => {
      resolveEdit();
      await pendingRun;
    });
    expect(recovery.result.current.mismatch).toBeNull();

    expect(clearPaused).toHaveBeenCalledExactlyOnceWith(pause);

    // 3. /retry hitting 4009 routes into RouteMismatchBanner instead of generic error notice.
    await act(async () => {
      await recovery.result.current.runSlashRetry({
        confirmRouteForWrite: async () => ({
          sessionId: "gw-post-rw",
          expectedRoute: "rt1:11111111111111111111111111111111",
          model: "old-m",
          provider: "anthropic",
        }),
        targetRowId: 203,
        targetText: "上一问",
        fallbackSessionId: "gw-post-rw",
      });
    });
    expect(recovery.result.current.mismatch).toMatchObject({
      actionKind: "regenerate",
      expectedModel: "old-m",
      actualRoute,
    });
  });

  it("P1-4 & P1-5 & P1-7: carries queuedEntryId across nested 4009s without rebinding unrelated queued items, and uses live edited draft/attachments", async () => {
    const store = createStore();
    store.set(activeProfileAtom, "chief");
    const wrapper = ({ children }: PropsWithChildren) => <Provider store={store}>{children}</Provider>;
    const queueKey = "chief:sess-p14";
    const q1 = enqueueQueuedPrompt(
      queueKey,
      {
        text: "queued-1",
        attachments: [],
        ownerProfile: "chief",
        routeToken: "rt1:11111111111111111111111111111111",
        routeModel: "model-old",
      },
      100,
    )!;
    const q2 = enqueueQueuedPrompt(
      queueKey,
      {
        text: "unrelated-queued-2",
        attachments: [],
        ownerProfile: "chief",
        routeToken: "rt1:11111111111111111111111111111111",
        routeModel: "model-old",
      },
      200,
    )!;

    try {
      const actualRoute = {
        model: "gpt-5.4",
        provider: "openai",
        source: "profile_default" as const,
        revision: 12,
        token: "rt1:77777777777777777777777777777777",
        pending: null,
        conflict: null,
      };
      store.set(routeMismatchByKeyAtom, {
        '["chief","sess-p14"]': {
          profile: "chief",
          sessionId: "sess-p14",
          expectedModel: "model-old",
          actualRoute,
          draft: { text: "original restored draft", attachments: [] },
          queuedEntryId: q1.id,
          actionKind: "send",
          createdAt: 2001,
        },
      });

      const editedAttachment: ComposerAttachment = {
        id: "att-live",
        kind: "file",
        name: "live.txt",
        source: "path",
        path: "/tmp/live.txt",
        status: "ready",
      };
      const readLiveDraft = vi.fn(() => ({
        text: "user edited after 4009",
        attachments: [editedAttachment],
        version: 42,
      }));
      const onClearDraft = vi.fn();
      const submitPayload = vi.fn(async (_payload, _update, delivery) => {
        // Simulate server admission calling onDelivered once.
        delivery?.onDelivered?.();
      });

      const recovery = renderHook(
        () =>
          useRouteMismatchRecovery({
            ownerProfile: "chief",
            taskId: "sess-p14",
            restSessionId: "sess-p14",
            runtimeSessionId: "gw-p14",
            queueKey,
            enabledSkillNames: [],
            ensureGatewaySession: async () => "gw-p14",
            setSessionModel: vi.fn(),
            confirmModel: vi.fn().mockResolvedValue(true),
            submitPayload,
            editSessionMessage: vi.fn(),
            regenerateSessionMessage: vi.fn(),
            getSessionUsage: vi.fn().mockResolvedValue({}),
            setSessionUsage: vi.fn(),
            onRestoreDraft: vi.fn(),
            onClearDraft,
            readLiveDraft,
          }),
        { wrapper },
      );

      await act(async () => {
        await recovery.result.current.useActualAndSend();
      });

      // P1-7: submitted LIVE edited text & attachments, cleared ONLY accepted version 42!
      expect(submitPayload).toHaveBeenCalledWith(
        expect.objectContaining({
          text: "user edited after 4009",
          attachments: [editedAttachment],
        }),
        undefined,
        expect.objectContaining({
          queued: true,
          queuedEntryId: q1.id,
          expectedRoute: actualRoute.token,
        }),
      );
      expect(onClearDraft).toHaveBeenCalledWith(42);

      // P1-4: q1 was settled & removed once.
      // P1-5: unrelated q2 MUST remain in queue with its ORIGINAL routeToken (NOT silently rebound!).
      const queueView = renderHook(() => useQueuedPrompts(queueKey));
      expect(queueView.result.current).toHaveLength(1);
      expect(queueView.result.current[0]?.id).toBe(q2.id);
      expect(queueView.result.current[0]?.routeToken).toBe("rt1:11111111111111111111111111111111");
    } finally {
      removeQueuedPrompt(queueKey, q1.id);
      removeQueuedPrompt(queueKey, q2.id);
    }
  });

  it("P1-6 & P1-1: aligns pending route button copy with sent pending.token, distinguishes same-model diff-provider, disables awaiting_confirm and unmatchedClaim", async () => {
    const store = createStore();
    store.set(activeProfileAtom, "chief");
    const wrapper = ({ children }: PropsWithChildren) => <Provider store={store}>{children}</Provider>;

    // Case 1: Active A + queued pending B -> banner copy AND sent token MUST both target B!
    const routeWithPending = {
      model: "model-a",
      provider: "openai",
      source: "session_pick" as const,
      revision: 8,
      token: "rt1:11111111111111111111111111111111",
      pending: {
        model: "model-b",
        provider: "anthropic",
        token: "rt1:99999999999999999999999999999999",
        state: "queued" as const,
      },
      conflict: null,
    };
    const submitPayload = vi.fn().mockResolvedValue(undefined);
    store.set(routeMismatchByKeyAtom, {
      '["chief","sess-pend"]': {
        profile: "chief",
        sessionId: "sess-pend",
        expectedModel: "model-b",
        expectedProvider: "custom:other", // Same model name as pending, DIFFERENT provider!
        actualRoute: routeWithPending,
        draft: { text: "pending check", attachments: [] },
        actionKind: "send",
        createdAt: 3001,
      },
    });

    const recovery = renderHook(
      () =>
        useRouteMismatchRecovery({
          ownerProfile: "chief",
          taskId: "sess-pend",
          restSessionId: "sess-pend",
          runtimeSessionId: "gw-pend",
          queueKey: "chief:sess-pend",
          enabledSkillNames: [],
          ensureGatewaySession: async () => "gw-pend",
          setSessionModel: vi.fn(),
          confirmModel: vi.fn().mockResolvedValue(true),
          submitPayload,
          editSessionMessage: vi.fn(),
          regenerateSessionMessage: vi.fn(),
          getSessionUsage: vi.fn().mockResolvedValue({}),
          setSessionUsage: vi.fn(),
          onRestoreDraft: vi.fn(),
          onClearDraft: vi.fn(),
        }),
      { wrapper },
    );

    const { rerender } = render(
      <RouteMismatchBanner
        mismatch={recovery.result.current.mismatch!}
        busy={false}
        onSwitchAndSend={recovery.result.current.switchAndSend}
        onUseActualAndSend={recovery.result.current.useActualAndSend}
        onDismiss={recovery.result.current.dismiss}
      />,
    );

    // Same model ("model-b") on different provider MUST show switch-back button with provider disambiguation!
    expect(screen.getByRole("button", { name: /切换为 model-b \(custom:other\) 并发送/ })).toBeTruthy();
    // "Use actual" button MUST display pending model-b (anthropic), NOT active model-a!
    expect(screen.getByRole("button", { name: /改用 model-b \(anthropic\) 发送/ })).toBeTruthy();

    await act(async () => {
      await recovery.result.current.useActualAndSend();
    });
    expect(submitPayload).toHaveBeenCalledWith(
      expect.objectContaining({ text: "pending check" }),
      undefined,
      expect.objectContaining({ expectedRoute: "rt1:99999999999999999999999999999999" }),
    );

    // Case 2: pending.state === awaiting_confirm -> button disabled & awaiting notice shown.
    rerender(
      <RouteMismatchBanner
        mismatch={{
          profile: "chief",
          sessionId: "sess-pend",
          expectedModel: "old-m",
          actualRoute: {
            ...routeWithPending,
            pending: { ...routeWithPending.pending, state: "awaiting_confirm" },
          },
          draft: { text: "awaiting check", attachments: [] },
          actionKind: "send",
          createdAt: 3002,
        }}
        busy={false}
        onSwitchAndSend={vi.fn()}
        onUseActualAndSend={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    const useActualBtn = screen.getByRole("button", { name: /改用 model-b 发送/ }) as HTMLButtonElement;
    expect(useActualBtn.disabled).toBe(true);

    // Case 3 (P1-1): unmatchedClaim -> 1-click resend buttons are hidden/disabled!
    rerender(
      <RouteMismatchBanner
        mismatch={{
          profile: "chief",
          sessionId: "sess-pend",
          expectedModel: "old-m",
          actualRoute: { ...routeWithPending, pending: null },
          actionKind: "send",
          unmatchedClaim: true,
          createdAt: 3003,
        }}
        busy={false}
        onSwitchAndSend={vi.fn()}
        onUseActualAndSend={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: /切换为/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /改用/ })).toBeNull();
    expect(screen.getByText(/无法自动定位原请求内容/)).toBeTruthy();
  });

  it("P1-3 & P1-6: recovery edit registers pendingRouteSubmission for subsequent claim 4009, interactive recovery awaits admission before clearing draft, and delayed older receipt never clears newer mismatch", async () => {
    const store = createStore();
    store.set(activeProfileAtom, "chief");
    const wrapper = ({ children }: PropsWithChildren) => <Provider store={store}>{children}</Provider>;
    const actualRoute = {
      model: "gpt-5.4",
      provider: "openai",
      source: "profile_default" as const,
      revision: 12,
      token: "rt1:88888888888888888888888888888888",
      pending: null,
      conflict: null,
    };

    // 1. P1-3: Recovery-triggered edit registers submissionId in pendingRouteSubmissions so a follow-up claim-stage 4009 matches cleanly!
    let capturedSubId = "";
    const editSessionMessage = vi.fn(async (_sid: string, params: { submissionId?: string }) => {
      capturedSubId = params.submissionId ?? "";
      return { edited: true };
    });
    store.set(routeMismatchByKeyAtom, {
      '["chief","sess-claim-edit"]': {
        profile: "chief",
        sessionId: "sess-claim-edit",
        expectedModel: "old-m",
        actualRoute,
        actionKind: "edit",
        rewindCompleted: true,
        submittedText: "recovered edit text",
        editParams: { rowId: 203, text: "recovered edit text" },
        createdAt: 4001,
      },
    });
    const editRecovery = renderHook(
      () =>
        useRouteMismatchRecovery({
          ownerProfile: "chief",
          taskId: "sess-claim-edit",
          restSessionId: "sess-claim-edit",
          runtimeSessionId: "gw-claim-edit",
          queueKey: "chief:sess-claim-edit",
          enabledSkillNames: [],
          ensureGatewaySession: async () => "gw-claim-edit",
          setSessionModel: vi.fn(),
          confirmModel: vi.fn().mockResolvedValue(true),
          submitPayload: vi.fn(),
          editSessionMessage,
          regenerateSessionMessage: vi.fn(),
          getSessionUsage: vi.fn().mockResolvedValue({}),
          setSessionUsage: vi.fn(),
          onRestoreDraft: vi.fn(),
          onClearDraft: vi.fn(),
        }),
      { wrapper },
    );
    await act(async () => {
      await editRecovery.result.current.useActualAndSend();
    });
    expect(capturedSubId).toBeTruthy();
    const matchedClaim = consumePendingRouteSubmission({
      profile: "chief",
      sessionIds: ["gw-claim-edit"],
      submissionId: capturedSubId,
    });
    expect(matchedClaim).toMatchObject({
      actionKind: "edit",
      submittedText: "recovered edit text",
      expectedModel: "gpt-5.4",
      expectedToken: actualRoute.token,
    });

    // 2. P1-6: Interactive recovery with real useSubmitRecoverablePrompt awaits admission before clearing draft!
    let resolveDelayedSend!: () => void;
    const gw = createGatewayMock({
      sendPrompt: vi
        .fn()
        // Attempt 1 fails with busy -> draft MUST NOT be cleared!
        .mockRejectedValueOnce(new GatewayRpcError(4009, "session busy", { reason: "session_busy" }))
        // Attempt 2 delays receipt until after a newer mismatch is recorded (P1-3 delayed receipt check)
        .mockImplementationOnce(() => new Promise<void>((done) => { resolveDelayedSend = done; })),
    });
    const submitHook = renderHook(() => useSubmitRecoverablePrompt(gw as never), { wrapper });
    const onClearDraft = vi.fn();
    store.set(routeMismatchByKeyAtom, {
      '["chief","sess-await-draft"]': {
        profile: "chief",
        sessionId: "sess-await-draft",
        expectedModel: "old-m",
        actualRoute,
        draft: { text: "keep me if busy", attachments: [] },
        actionKind: "send",
        createdAt: 5001,
      },
    });
    const draftRecovery = renderHook(
      () =>
        useRouteMismatchRecovery({
          ownerProfile: "chief",
          taskId: "sess-await-draft",
          restSessionId: "sess-await-draft",
          runtimeSessionId: "gw-await-draft",
          queueKey: "chief:sess-await-draft",
          enabledSkillNames: [],
          ensureGatewaySession: async () => "gw-await-draft",
          setSessionModel: vi.fn(),
          confirmModel: vi.fn().mockResolvedValue(true),
          submitPayload: async (p, _u, d) => {
            await submitHook.result.current(
              {
                kind: "existing",
                sessionId: "sess-await-draft",
                persistentId: "sess-await-draft",
                ownerProfile: "chief",
                expectedRoute: d?.expectedRoute,
                awaitAdmission: d?.awaitAdmission,
                connect: async () => "gw-await-draft",
              },
              p,
              { updateAttachment: vi.fn() },
            );
          },
          editSessionMessage: vi.fn(),
          regenerateSessionMessage: vi.fn(),
          getSessionUsage: vi.fn().mockResolvedValue({}),
          setSessionUsage: vi.fn(),
          onRestoreDraft: vi.fn(),
          onClearDraft,
        }),
      { wrapper },
    );

    // Attempt 1 rejects with busy -> onClearDraft MUST NOT have been called and banner stays open!
    await act(async () => {
      await draftRecovery.result.current.useActualAndSend();
    });
    expect(onClearDraft).not.toHaveBeenCalled();
    expect(draftRecovery.result.current.mismatch).not.toBeNull();

    // Attempt 2 starts; while receipt is delayed, a NEWER mismatch (createdAt > attemptStartedAt) arrives.
    // When delayed receipt finally resolves, it MUST NOT wipe the newer mismatch (P1-3)!
    let pendingDelayed!: Promise<void>;
    act(() => {
      pendingDelayed = submitHook.result.current(
        {
          kind: "existing",
          sessionId: "sess-await-draft",
          persistentId: "sess-await-draft",
          ownerProfile: "chief",
          expectedRoute: actualRoute.token,
          awaitAdmission: true,
          connect: async () => "gw-await-draft",
        },
        { text: "delayed send", attachments: [] },
        { updateAttachment: vi.fn() },
      );
    });
    await waitFor(() => expect(gw.sendPrompt).toHaveBeenCalledTimes(2));
    const newerCreatedAt = Date.now() + 5_000;
    act(() => {
      store.set(setRouteMismatchAtom, {
        profile: "chief",
        sessionId: "sess-await-draft",
        expectedModel: "newer-expected",
        actualRoute,
        actionKind: "send",
        createdAt: newerCreatedAt,
      });
    });
    await act(async () => {
      resolveDelayedSend();
      await pendingDelayed;
    });
    expect(readRouteMismatch(store.get(routeMismatchByKeyAtom), "chief", ["sess-await-draft"])?.createdAt).toBe(
      newerCreatedAt,
    );
  });

  it("P1-2, P1-5 & P1-6: recovery edit (keepOriginal) re-checks drift before branch, normal send aborts on awaiting_confirm, old busy retry respects queue drift hold, banner success clears stale busy notice, and same-ms monotonic seq protects newer mismatches", async () => {
    const store = createStore();
    store.set(activeProfileAtom, "chief");
    const wrapper = ({ children }: PropsWithChildren) => <Provider store={store}>{children}</Provider>;

    const routeA = {
      model: "model-a",
      provider: "openai",
      source: "session_pick" as const,
      revision: 3,
      token: "rt1:11111111111111111111111111111111",
      pending: null,
      conflict: null,
    };
    const routeB = {
      model: "model-b",
      provider: "anthropic",
      source: "session_pick" as const,
      revision: 4,
      token: "rt1:22222222222222222222222222222222",
      pending: null,
      conflict: null,
    };
    const routeC = {
      model: "model-c",
      provider: "custom:strata",
      source: "session_pick" as const,
      revision: 5,
      token: "rt1:33333333333333333333333333333333",
      pending: null,
      conflict: null,
    };

    // 1. P1-2a: Recovery edit (keepOriginal=true) where ensureGatewaySession drifts route B -> C MUST abort BEFORE calling editSessionMessage (zero branch/rewind)!
    const editSessionMessage = vi.fn();
    store.set(setRouteMismatchAtom, {
      profile: "chief",
      sessionId: "sess-rec-edit",
      expectedModel: "model-a",
      actualRoute: routeB,
      actionKind: "edit",
      editParams: { rowId: 40, text: "edited branch text", keepOriginal: true },
      createdAt: 6001,
    });
    const recEdit = renderHook(
      () =>
        useRouteMismatchRecovery({
          ownerProfile: "chief",
          taskId: "sess-rec-edit",
          restSessionId: "sess-rec-edit",
          runtimeSessionId: "gw-rec-edit",
          queueKey: "chief:sess-rec-edit",
          enabledSkillNames: [],
          ensureGatewaySession: async () => {
            store.set(recordSessionRouteAtom, {
              profile: "chief",
              sessionIds: ["gw-rec-edit", "sess-rec-edit"],
              route: routeC,
              fromWireRouteView: true,
              origin: "rpc_resume",
            });
            return "gw-rec-edit";
          },
          setSessionModel: vi.fn(),
          confirmModel: vi.fn().mockResolvedValue(true),
          submitPayload: vi.fn(),
          editSessionMessage,
          regenerateSessionMessage: vi.fn(),
          getSessionUsage: vi.fn().mockResolvedValue({}),
          setSessionUsage: vi.fn(),
          onRestoreDraft: vi.fn(),
          onClearDraft: vi.fn(),
        }),
      { wrapper },
    );
    await act(async () => {
      await recEdit.result.current.useActualAndSend();
    });
    expect(editSessionMessage).not.toHaveBeenCalled();
    expect(readRouteMismatch(store.get(routeMismatchByKeyAtom), "chief", ["sess-rec-edit"])?.actualRoute).toEqual(
      routeC,
    );

    // 2. P1-2b: Normal send where resume flips pending.state to awaiting_confirm MUST abort with RouteUnconfirmedError instead of sending stale token B!
    const gwAwait = createGatewayMock();
    const submitAwait = renderHook(() => useSubmitRecoverablePrompt(gwAwait as never), { wrapper });
    const onUnconfirmedRoute = vi.fn();
    await expect(
      submitAwait.result.current(
        {
          kind: "existing",
          sessionId: "sess-await-normal",
          ownerProfile: "chief",
          expectedRoute: routeB.token,
          awaitAdmission: true,
          onUnconfirmedRoute,
          connect: async () => {
            store.set(recordSessionRouteAtom, {
              profile: "chief",
              sessionIds: ["gw-await-normal", "sess-await-normal"],
              route: {
                ...routeA,
                pending: {
                  model: "model-b",
                  provider: "anthropic",
                  token: routeB.token,
                  state: "awaiting_confirm",
                },
              },
              fromWireRouteView: true,
              origin: "rpc_resume",
            });
            return "gw-await-normal";
          },
        },
        { text: "do not reuse B", attachments: [] },
        { updateAttachment: vi.fn() },
      ),
    ).rejects.toBeInstanceOf(RouteUnconfirmedError);
    expect(gwAwait.sendPrompt).not.toHaveBeenCalled();
    expect(onUnconfirmedRoute).toHaveBeenCalledTimes(1);

    // 3. P1-5: Old busy "重新发送" notice for a queued entry whose session drifted externally A -> B MUST NOT send on B or remove queue entry!
    const qKey = "chief:sess-q-busy";
    const qEntry = enqueueQueuedPrompt(
      qKey,
      {
        text: "queued item hit busy then drifted",
        attachments: [],
        ownerProfile: "chief",
        routeToken: routeA.token,
        routeModel: routeA.model,
      },
      7000,
    )!;
    try {
      store.set(recordSessionRouteAtom, {
        profile: "chief",
        sessionIds: ["gw-q-busy", "sess-q-busy"],
        route: routeA,
        fromWireRouteView: true,
        origin: "rpc_resume",
      });
      const gwQ = createGatewayMock({
        sendPrompt: vi.fn().mockRejectedValueOnce(new Error("session busy")),
      });
      const submitQ = renderHook(() => useSubmitRecoverablePrompt(gwQ as never), { wrapper });
      const onDeliveredQ = vi.fn();
      await expect(
        submitQ.result.current(
          {
            kind: "existing",
            sessionId: "sess-q-busy",
            persistentId: "sess-q-busy",
            ownerProfile: "chief",
            queued: true,
            queuedEntryId: qEntry.id,
            queueKey: qKey,
            expectedRoute: routeA.token,
            onDelivered: onDeliveredQ,
            connect: async () => "gw-q-busy",
          },
          { text: qEntry.text, attachments: [] },
          { updateAttachment: vi.fn() },
        ),
      ).rejects.toThrow("session busy");
      const qNotice = Object.values(store.get(promptNoticesAtom)).find(
        (n) => n.sessionId === "sess-q-busy" && n.queuedEntryId === qEntry.id,
      );
      expect(qNotice).toBeDefined();

      // External drift A -> B while busy notice is visible!
      store.set(recordSessionRouteAtom, {
        profile: "chief",
        sessionIds: ["gw-q-busy", "sess-q-busy"],
        route: routeB,
        fromWireRouteView: true,
        origin: "ws_event",
      });
      await act(async () => {
        qNotice!.resend();
        await new Promise((r) => setTimeout(r, 20));
      });
      // sendPrompt MUST NOT be called a second time on drifted B, and queue entry MUST stay intact!
      expect(gwQ.sendPrompt).toHaveBeenCalledTimes(1);
      expect(onDeliveredQ).not.toHaveBeenCalled();
      const qView = renderHook(() => useQueuedPrompts(qKey));
      expect(qView.result.current.some((e) => e.id === qEntry.id)).toBe(true);
    } finally {
      removeQueuedPrompt(qKey, qEntry.id);
    }

    // 4. P1-6a: Banner attempt #1 hits busy -> leaves notice -> banner attempt #2 succeeds -> clears & dismisses stale busy notice!
    const gwBanner = createGatewayMock({
      sendPrompt: vi
        .fn()
        .mockRejectedValueOnce(new Error("session busy"))
        .mockResolvedValueOnce({ status: "started", admission_id: "adm-ok-2" }),
    });
    const submitBanner = renderHook(() => useSubmitRecoverablePrompt(gwBanner as never), { wrapper });
    store.set(setRouteMismatchAtom, {
      profile: "chief",
      sessionId: "sess-banner-busy",
      expectedModel: "model-a",
      actualRoute: routeB,
      draft: { text: "retry after busy", attachments: [] },
      actionKind: "send",
      createdAt: 8001,
    });
    const bannerHook = renderHook(
      () =>
        useRouteMismatchRecovery({
          ownerProfile: "chief",
          taskId: "sess-banner-busy",
          restSessionId: "sess-banner-busy",
          runtimeSessionId: "gw-banner-busy",
          queueKey: "chief:sess-banner-busy",
          enabledSkillNames: [],
          ensureGatewaySession: async () => "gw-banner-busy",
          setSessionModel: vi.fn(),
          confirmModel: vi.fn().mockResolvedValue(true),
          submitPayload: async (p, _u, d) => {
            await submitBanner.result.current(
              {
                kind: "existing",
                sessionId: "sess-banner-busy",
                persistentId: "sess-banner-busy",
                ownerProfile: "chief",
                expectedRoute: d?.expectedRoute,
                awaitAdmission: d?.awaitAdmission,
                recoveryGroupId: d?.recoveryGroupId,
                connect: async () => "gw-banner-busy",
              },
              p,
              { updateAttachment: vi.fn() },
            );
          },
          editSessionMessage: vi.fn(),
          regenerateSessionMessage: vi.fn(),
          getSessionUsage: vi.fn().mockResolvedValue({}),
          setSessionUsage: vi.fn(),
          onRestoreDraft: vi.fn(),
          onClearDraft: vi.fn(),
        }),
      { wrapper },
    );
    await act(async () => {
      await bannerHook.result.current.useActualAndSend();
    });
    const staleNotices = Object.values(store.get(promptNoticesAtom)).filter(
      (n) => n.sessionId === "sess-banner-busy",
    );
    expect(staleNotices).toHaveLength(1);
    const staleNoticeRef = staleNotices[0]!;

    // Attempt #2 succeeds -> stale busy notice MUST be removed AND calling old resend() MUST be a no-op!
    await act(async () => {
      await bannerHook.result.current.useActualAndSend();
    });
    expect(
      Object.values(store.get(promptNoticesAtom)).filter((n) => n.sessionId === "sess-banner-busy"),
    ).toHaveLength(0);
    await act(async () => {
      staleNoticeRef.resend();
      await new Promise((r) => setTimeout(r, 15));
    });
    expect(gwBanner.sendPrompt).toHaveBeenCalledTimes(2);

    // 5. P1-6b: Same-millisecond Date.now() race — delayed older receipt NEVER clears a newer mismatch recorded in the exact same millisecond!
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    try {
      let resolveSameMs!: () => void;
      const gwSameMs = createGatewayMock({
        sendPrompt: vi.fn(() => new Promise<void>((done) => { resolveSameMs = done; })),
      });
      const submitSameMs = renderHook(() => useSubmitRecoverablePrompt(gwSameMs as never), { wrapper });
      let pendingSameMs!: Promise<void>;
      act(() => {
        pendingSameMs = submitSameMs.result.current(
          {
            kind: "existing",
            sessionId: "sess-same-ms",
            persistentId: "sess-same-ms",
            ownerProfile: "chief",
            expectedRoute: routeB.token,
            awaitAdmission: true,
            connect: async () => "gw-same-ms",
          },
          { text: "same ms attempt", attachments: [] },
          { updateAttachment: vi.fn() },
        );
      });
      await waitFor(() => expect(gwSameMs.sendPrompt).toHaveBeenCalledTimes(1));

      // Newer mismatch recorded at the EXACT SAME millisecond (1_700_000_000_000)!
      act(() => {
        store.set(setRouteMismatchAtom, {
          profile: "chief",
          sessionId: "sess-same-ms",
          expectedModel: "same-ms-newer",
          actualRoute: routeC,
          actionKind: "send",
          createdAt: Date.now(),
        });
      });

      await act(async () => {
        resolveSameMs();
        await pendingSameMs;
      });
      expect(readRouteMismatch(store.get(routeMismatchByKeyAtom), "chief", ["sess-same-ms"])).toMatchObject({
        expectedModel: "same-ms-newer",
        actualRoute: routeC,
      });
    } finally {
      nowSpy.mockRestore();
    }
  });

  it.each(["switchAndSend", "useActualAndSend"] as const)(
    "%s preserves a new claim and restores its draft even within the same millisecond",
    async (action) => {
      const store = createStore();
      const wrapper = ({ children }: PropsWithChildren) => <Provider store={store}>{children}</Provider>;
      const actualRoute = {
        model: "actual", provider: "openai", source: "profile_default" as const, revision: 1,
        token: "rt1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", pending: null, conflict: null,
      };
      const fail = (text: string) => store.set(setRouteMismatchAtom, {
        profile: "chief", sessionId: "same-ms", expectedModel: "old", actualRoute,
        draft: { text, attachments: [] }, actionKind: "send", createdAt: 123,
      });
      fail("first");
      const onClearDraft = vi.fn();
      const onRestoreDraft = vi.fn();
      const submitPayload = vi.fn(async () => { fail("second"); });
      const { result } = renderHook(() => useRouteMismatchRecovery({
        ownerProfile: "chief", taskId: "same-ms", restSessionId: "same-ms", runtimeSessionId: "same-ms",
        queueKey: null, enabledSkillNames: [], ensureGatewaySession: async () => "same-ms",
        setSessionModel: vi.fn().mockResolvedValue({ route: actualRoute }), confirmModel: vi.fn(),
        submitPayload, editSessionMessage: vi.fn(), regenerateSessionMessage: vi.fn(),
        getSessionUsage: vi.fn(), setSessionUsage: vi.fn(), onRestoreDraft, onClearDraft,
      }), { wrapper });
      const before = result.current.mismatch?.seq;
      await act(async () => { await result.current[action](); });
      expect(submitPayload).toHaveBeenCalledOnce();
      expect(result.current.mismatch?.seq).toBeGreaterThan(before!);
      expect(result.current.mismatch?.draft?.text).toBe("second");
      expect(onRestoreDraft).toHaveBeenLastCalledWith({ text: "second", attachments: [] });
      expect(onClearDraft).not.toHaveBeenCalled();
    },
  );

  it("never prepends [Hermes UI Workspace] to leading slash commands and announces workspace on the next normal turn", async () => {
    const store = createStore();
    store.set(activeProfileAtom, "default");
    const gw = createGatewayMock({
      sendPrompt: vi.fn(
        async (
          _sid: string,
          _promptText: string,
          opts?: { dispatch?: { onDispatched?: () => void } },
        ) => {
          opts?.dispatch?.onDispatched?.();
        },
      ),
    });
    const wrapper = ({ children }: PropsWithChildren) => <Provider store={store}>{children}</Provider>;
    const { result } = renderHook(() => useSubmitRecoverablePrompt(gw as never), { wrapper });

    await act(async () => {
      await result.current(
        {
          kind: "existing",
          sessionId: "sess-slash-ws",
          persistentId: "sess-slash-ws",
          ownerProfile: "default",
          connect: async () => "gw-slash-ws",
        },
        {
          text: "/zerg on",
          attachments: [],
          workspacePath: "/tmp/demo-ws",
        },
        { updateAttachment: vi.fn() },
      );
    });
    expect(gw.sendPrompt).toHaveBeenNthCalledWith(
      1,
      "gw-slash-ws",
      "/zerg on",
      expect.any(Object),
    );

    await act(async () => {
      await result.current(
        {
          kind: "existing",
          sessionId: "sess-slash-ws",
          persistentId: "sess-slash-ws",
          ownerProfile: "default",
          connect: async () => "gw-slash-ws",
        },
        {
          text: "/zerg off",
          attachments: [],
          workspacePath: "/tmp/demo-ws",
        },
        { updateAttachment: vi.fn() },
      );
    });
    expect(gw.sendPrompt).toHaveBeenNthCalledWith(
      2,
      "gw-slash-ws",
      "/zerg off",
      expect.any(Object),
    );

    // Next normal prompt still gets the workspace announcement once.
    await act(async () => {
      await result.current(
        {
          kind: "existing",
          sessionId: "sess-slash-ws",
          persistentId: "sess-slash-ws",
          ownerProfile: "default",
          connect: async () => "gw-slash-ws",
        },
        {
          text: "开始核对任务",
          attachments: [],
          workspacePath: "/tmp/demo-ws",
        },
        { updateAttachment: vi.fn() },
      );
    });
    const thirdSent = gw.sendPrompt.mock.calls[2]?.[1] as string;
    expect(thirdSent).toContain("[Hermes UI Workspace]");
    expect(thirdSent).toContain("workspace=/tmp/demo-ws");
    expect(thirdSent.endsWith("开始核对任务")).toBe(true);

    // POSIX file paths with `/` inside the leading token are NOT slash commands.
    await act(async () => {
      await result.current(
        {
          kind: "existing",
          sessionId: "sess-path-ws",
          persistentId: "sess-path-ws",
          ownerProfile: "default",
          connect: async () => "gw-path-ws",
        },
        {
          text: "/Users/enzo/project 请帮我检查",
          attachments: [],
          workspacePath: "/tmp/demo-path-ws",
        },
        { updateAttachment: vi.fn() },
      );
    });
    const pathSent = gw.sendPrompt.mock.calls[3]?.[1] as string;
    expect(pathSent).toContain("[Hermes UI Workspace]");
    expect(pathSent).toContain("/Users/enzo/project 请帮我检查");
  });
});
