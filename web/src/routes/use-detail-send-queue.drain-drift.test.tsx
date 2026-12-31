// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { enqueueQueuedPrompt, removeQueuedPrompt } from "@/stores/composer-queue";
import { useDetailSendQueue } from "./use-detail-send-queue";

const queueKey = "v2:managed:relative:default:sess-drift";
const createdIds: string[] = [];

afterEach(() => {
  for (const id of createdIds.splice(0)) {
    removeQueuedPrompt(queueKey, id);
  }
});

describe("useDetailSendQueue drainQueuedEntryIdle route-drift guard (H319 P1-2)", () => {
  it("blocks drainQueuedEntryIdle when hasExternalRouteDrift is true and drains cleanly once aligned", async () => {
    const store = createStore();
    const wrapper = ({ children }: { children: ReactNode }) => <Provider store={store}>{children}</Provider>;
    const entry = enqueueQueuedPrompt(
      queueKey,
      {
        text: "排队中的问题",
        attachments: [],
        ownerProfile: "default",
        routeToken: "rt1:new-model",
        routeModel: "openai/gpt-5.4",
      },
      1000,
    )!;
    createdIds.push(entry.id);

    const submitPayload = vi.fn(async () => {});
    const redirectSession = vi.fn(async () => "redirected" as const);
    const timelineRef = { current: vi.fn() };

    const { result, rerender } = renderHook(
      (props: { routeToken?: string; routeModel?: string }) =>
        useDetailSendQueue({
          queueKey,
          taskId: "sess-drift",
          ownerProfile: "default",
          runtimeSessionId: "gw-1",
          runtimeIsBusy: false,
          normalCompletions: 0,
          enabledSkillNames: [],
          currentRouteToken: props.routeToken,
          currentRouteModel: props.routeModel,
          supportsRouteGuard: true,
          isArchived: false,
          submitPayload,
          redirectSession,
          timelineRef,
          onPrefillQueuedEntry: vi.fn(),
        }),
      {
        initialProps: {
          routeToken: "rt1:old-model" as string | undefined,
          routeModel: "old-bad-model" as string | undefined,
        },
      },
    );

    // Drifted route (e.g. deferred pick refused and fell back to old-model) -> MUST NOT drain.
    act(() => {
      result.current.drainQueuedEntryIdle(entry.id);
    });
    expect(submitPayload).not.toHaveBeenCalled();
    expect(redirectSession).not.toHaveBeenCalled();

    // Unavailable token (awaiting_confirm) -> MUST NOT drain.
    rerender({ routeToken: undefined, routeModel: "openai/gpt-5.4" });
    act(() => {
      result.current.drainQueuedEntryIdle(entry.id);
    });
    expect(submitPayload).not.toHaveBeenCalled();
    expect(redirectSession).not.toHaveBeenCalled();

    // Aligned route -> drains directly via submitPayload (never redirectSession).
    rerender({ routeToken: "rt1:new-model", routeModel: "openai/gpt-5.4" });
    await act(async () => {
      result.current.drainQueuedEntryIdle(entry.id);
      await Promise.resolve();
    });
    expect(submitPayload).toHaveBeenCalledTimes(1);
    expect(redirectSession).not.toHaveBeenCalled();
  });
});
