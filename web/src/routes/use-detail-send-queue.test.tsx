// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RouteMismatchError } from "@/lib/session-route";
import {
  enqueueQueuedPrompt,
  rebindQueuedPromptsRoute,
  removeQueuedPrompt,
} from "@/stores/composer-queue";
import { useDetailSendQueue } from "./use-detail-send-queue";

const QUEUE_KEY = "test-profile:sess-q";
const trackedIds: string[] = [];

function clearQueue() {
  for (const id of trackedIds.splice(0)) {
    removeQueuedPrompt(QUEUE_KEY, id);
  }
}

beforeEach(() => {
  clearQueue();
});

afterEach(() => {
  clearQueue();
  cleanup();
});

describe("useDetailSendQueue (H192 queue governance)", () => {
  it("pauses auto-drain on external route drift and resumes only after explicit user confirmation", async () => {
    const submitPayload = vi.fn().mockResolvedValue(undefined);
    const redirectSession = vi.fn().mockResolvedValue("rejected");
    const timelineRef = { current: vi.fn() };

    const e1 = enqueueQueuedPrompt(
      QUEUE_KEY,
      {
        text: "queued follow-up",
        attachments: [],
        ownerProfile: "test-profile",
        routeToken: "rt1:11111111111111111111111111111111",
        routeModel: "claude-sonnet-4-6",
        routeProvider: "anthropic",
      },
      1000,
    )!;
    trackedIds.push(e1.id);

    type Props = { busy: boolean; completions: number; token: string; model: string; provider: string };
    const { result, rerender } = renderHook(
      ({ busy, completions, token, model, provider }: Props) =>
        useDetailSendQueue({
          queueKey: QUEUE_KEY,
          taskId: "sess-q",
          ownerProfile: "test-profile",
          runtimeSessionId: "gw-q",
          runtimeIsBusy: busy,
          normalCompletions: completions,
          enabledSkillNames: [],
          currentRouteToken: token,
          currentRouteModel: model,
          currentRouteProvider: provider,
          submitPayload,
          redirectSession,
          timelineRef,
          onPrefillQueuedEntry: vi.fn(),
        }),
      {
        initialProps: {
          busy: true,
          completions: 0,
          token: "rt1:11111111111111111111111111111111",
          model: "claude-sonnet-4-6",
          provider: "anthropic",
        },
      },
    );

    // External config change / other client changes route while turn settles.
    rerender({
      busy: false,
      completions: 1,
      token: "rt1:22222222222222222222222222222222",
      model: "qwen3:32b",
      provider: "custom:strata",
    });

    // Auto-drain MUST be paused and expose routeDriftHold.
    expect(submitPayload).not.toHaveBeenCalled();
    expect(result.current.routeDriftHold).toMatchObject({
      currentModel: "qwen3:32b",
      queuedModel: "claude-sonnet-4-6",
    });
    expect(result.current.queuedPrompts).toHaveLength(1);

    // User clicks "continue with current model" -> rebinds route & drains with new token.
    await act(async () => {
      result.current.routeDriftHold?.onContinueWithCurrentRoute();
    });
    expect(submitPayload).toHaveBeenCalledTimes(1);
    expect(submitPayload).toHaveBeenCalledWith(
      expect.objectContaining({ text: "queued follow-up" }),
      undefined,
      expect.objectContaining({
        queued: true,
        expectedRoute: "rt1:22222222222222222222222222222222",
      }),
    );
    expect(result.current.queuedPrompts).toHaveLength(0);
  });

  it("auto-drains cleanly when the user explicitly switched model in Composer and rebound the queue", async () => {
    const submitPayload = vi.fn().mockResolvedValue(undefined);
    const timelineRef = { current: null };

    const e2 = enqueueQueuedPrompt(
      QUEUE_KEY,
      {
        text: "rebound message",
        attachments: [],
        ownerProfile: "test-profile",
        routeToken: "rt1:11111111111111111111111111111111",
        routeModel: "old-model",
        routeProvider: "openai",
      },
      2000,
    )!;
    trackedIds.push(e2.id);

    type Props = { busy: boolean; completions: number; token: string; model: string; provider: string };
    const { result, rerender } = renderHook(
      ({ busy, completions, token, model, provider }: Props) =>
        useDetailSendQueue({
          queueKey: QUEUE_KEY,
          taskId: "sess-q",
          ownerProfile: "test-profile",
          runtimeSessionId: "gw-q",
          runtimeIsBusy: busy,
          normalCompletions: completions,
          enabledSkillNames: [],
          currentRouteToken: token,
          currentRouteModel: model,
          currentRouteProvider: provider,
          submitPayload,
          redirectSession: vi.fn().mockResolvedValue("rejected"),
          timelineRef,
          onPrefillQueuedEntry: vi.fn(),
        }),
      {
        initialProps: {
          busy: true,
          completions: 0,
          token: "rt1:11111111111111111111111111111111",
          model: "old-model",
          provider: "openai",
        },
      },
    );

    // Explicit Composer switch rebinds queue entries to the new token.
    act(() => {
      rebindQueuedPromptsRoute(QUEUE_KEY, {
        token: "rt1:99999999999999999999999999999999",
        model: "new-model",
        provider: "custom:strata",
      });
    });

    await act(async () => {
      rerender({
        busy: false,
        completions: 1,
        token: "rt1:99999999999999999999999999999999",
        model: "new-model",
        provider: "custom:strata",
      });
    });

    expect(result.current.routeDriftHold).toBeNull();
    expect(submitPayload).toHaveBeenCalledTimes(1);
    expect(submitPayload).toHaveBeenCalledWith(
      expect.objectContaining({ text: "rebound message" }),
      undefined,
      expect.objectContaining({
        queued: true,
        expectedRoute: "rt1:99999999999999999999999999999999",
      }),
    );
  });

  it("surfaces non-mismatch drain errors visibly instead of swallowing them and keeps entry on RouteMismatchError", async () => {
    const submitPayload = vi
      .fn()
      .mockRejectedValueOnce(new Error("gateway unreachable"))
      .mockRejectedValueOnce(
        new RouteMismatchError({
          expectedToken: "rt1:11111111111111111111111111111111",
          actualModel: "actual-m",
          actualProvider: "openai",
          reason: "route_mismatch",
          actualRoute: {
            model: "actual-m",
            provider: "openai",
            source: "profile_default",
            revision: 5,
            token: "rt1:22222222222222222222222222222222",
            pending: null,
            conflict: null,
          },
        }),
      );
    const entry = enqueueQueuedPrompt(
      QUEUE_KEY,
      {
        text: "queued item",
        attachments: [],
        ownerProfile: "test-profile",
        routeToken: "rt1:11111111111111111111111111111111",
        routeModel: "old-model",
      },
      3000,
    )!;
    trackedIds.push(entry.id);

    const { result } = renderHook(() =>
      useDetailSendQueue({
        queueKey: QUEUE_KEY,
        taskId: "sess-q",
        ownerProfile: "test-profile",
        runtimeSessionId: "gw-q",
        runtimeIsBusy: false,
        normalCompletions: 0,
        enabledSkillNames: [],
        currentRouteToken: "rt1:11111111111111111111111111111111",
        currentRouteModel: "old-model",
        submitPayload,
        redirectSession: vi.fn().mockResolvedValue("rejected"),
        timelineRef: { current: null },
        onPrefillQueuedEntry: vi.fn(),
      }),
    );

    // 1. Network error -> surfaced in drainError, entry kept.
    await act(async () => {
      result.current.onQueueSendNow(entry.id);
    });
    expect(result.current.drainError).toContain("队列发送失败");
    expect(result.current.queuedPrompts).toHaveLength(1);

    // 2. RouteMismatchError -> delegated to RouteMismatchBanner (no redundant drainError), entry kept.
    await act(async () => {
      result.current.onQueueSendNow(entry.id);
    });
    expect(result.current.drainError).toBeUndefined();
    expect(result.current.queuedPrompts).toHaveLength(1);
  });

  it("P1-5: holds pre-upgrade / unbound queue entries (missing routeToken) under route-guard-v1 instead of silently binding", async () => {
    const submitPayload = vi.fn().mockResolvedValue(undefined);
    const unbound = enqueueQueuedPrompt(
      QUEUE_KEY,
      {
        text: "legacy queued message without routeToken",
        attachments: [],
        ownerProfile: "test-profile",
        // routeToken intentionally omitted (pre-upgrade / persisted before route-guard-v1)
      },
      4000,
    )!;
    trackedIds.push(unbound.id);

    const { result } = renderHook(() =>
      useDetailSendQueue({
        queueKey: QUEUE_KEY,
        taskId: "sess-q",
        ownerProfile: "test-profile",
        runtimeSessionId: "gw-q",
        runtimeIsBusy: false,
        normalCompletions: 1,
        enabledSkillNames: [],
        supportsRouteGuard: true,
        currentRouteToken: "rt1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        currentRouteModel: "qwen3:32b",
        currentRouteProvider: "custom:strata",
        submitPayload,
        redirectSession: vi.fn().mockResolvedValue("rejected"),
        timelineRef: { current: null },
        onPrefillQueuedEntry: vi.fn(),
      }),
    );

    // Auto-drain MUST hold and surface routeDriftHold.
    expect(submitPayload).not.toHaveBeenCalled();
    expect(result.current.routeDriftHold).not.toBeNull();
    expect(result.current.queuedPrompts).toHaveLength(1);

    // Manual onQueueSendNow MUST also refuse silent binding while unbound.
    await act(async () => {
      result.current.onQueueSendNow(unbound.id);
    });
    expect(submitPayload).not.toHaveBeenCalled();
    expect(result.current.drainError).toContain("尚未绑定当前会话模型");

    // Only explicit user confirmation rebinds and drains with currentRouteToken.
    await act(async () => {
      result.current.routeDriftHold?.onContinueWithCurrentRoute();
    });
    expect(submitPayload).toHaveBeenCalledTimes(1);
    expect(submitPayload).toHaveBeenCalledWith(
      expect.objectContaining({ text: "legacy queued message without routeToken" }),
      undefined,
      expect.objectContaining({
        queued: true,
        queuedEntryId: unbound.id,
        expectedRoute: "rt1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        onDelivered: expect.any(Function),
      }),
    );
    expect(result.current.queuedPrompts).toHaveLength(0);
  });
});
