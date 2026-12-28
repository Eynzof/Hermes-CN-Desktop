// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComposerAttachment } from "@/components/chat/composer-types";
import { GatewayRpcError } from "@/lib/gateway-client";
import { RouteMismatchError } from "@/lib/session-route";
import { chatRuntimeBySessionAtom } from "@/stores/chat";
import { createEmptyChatRuntime } from "@/stores/chat-runtime/types";
import { promptNoticesAtom } from "@/stores/prompt-recovery";
import {
  readRouteMismatch,
  readSessionRouteFromStore,
  routeMismatchByKeyAtom,
} from "@/stores/session-route";
import { activeProfileAtom } from "@/stores/ui";
import { useRouteMismatchRecovery } from "./use-route-mismatch-recovery";
import { useSubmitRecoverablePrompt } from "./use-submit-recoverable-prompt";

vi.mock("@/lib/gateway-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gateway-client")>();
  return {
    ...actual,
    getGatewayClient: () => ({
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
});
