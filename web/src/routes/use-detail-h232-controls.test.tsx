// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { createElement, type ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSurfaceMode } from "@hermes/protocol";

const activityWatchMocks = vi.hoisted(() => ({
  detachLiveImObserverSession: vi.fn(),
}));
vi.mock("@/lib/gateway-activity-watch", () => activityWatchMocks);

import {
  useDetailH232Controls,
  type UseDetailH232ControlsInput,
} from "./use-detail-h232-controls";

function makeWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const store = createStore();
  return ({ children }: { children: ReactNode }) =>
    createElement(
      MemoryRouter,
      null,
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(Provider, { store }, children),
      ),
    );
}

function baseProps(overrides: Partial<UseDetailH232ControlsInput> = {}): UseDetailH232ControlsInput {
  return {
    sessionId: "im-1",
    runtimeSessionId: "rt-im-1",
    ownerProfile: "default",
    title: "测试会话",
    runtimeSurfaceMode: "live_im",
    runtimeIsBusy: false,
    stopping: false,
    isBotChat: false,
    onStop: vi.fn(async () => {}),
    ...overrides,
  };
}

describe("useDetailH232Controls R1 regressions (P0-1 detach lifecycle & P1-1 locked mutations)", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("P0-1: detaches live_im session (using runtimeSessionId ?? sessionId) when leaving for local, and NEVER detaches local when entering live_im", () => {
    const wrapper = makeWrapper();
    const { rerender, unmount } = renderHook(
      (props: UseDetailH232ControlsInput) => useDetailH232Controls(props),
      {
        wrapper,
        initialProps: baseProps({
          sessionId: "im-1",
          runtimeSessionId: "rt-im-1",
          runtimeSurfaceMode: "live_im",
        }),
      },
    );

    expect(activityWatchMocks.detachLiveImObserverSession).not.toHaveBeenCalled();

    // Switch from live_im (im-1) -> local (local-2, e.g., after session.fork_local):
    // MUST detach rt-im-1!
    rerender(
      baseProps({
        sessionId: "local-2",
        runtimeSessionId: "local-2",
        runtimeSurfaceMode: "local",
      }),
    );
    expect(activityWatchMocks.detachLiveImObserverSession).toHaveBeenCalledTimes(1);
    expect(activityWatchMocks.detachLiveImObserverSession).toHaveBeenCalledWith(
      "rt-im-1",
      "default",
    );

    activityWatchMocks.detachLiveImObserverSession.mockClear();

    // Switch from local (local-2) -> live_im (im-3):
    // MUST NOT detach local-2!
    rerender(
      baseProps({
        sessionId: "im-3",
        runtimeSessionId: null,
        runtimeSurfaceMode: "live_im",
      }),
    );
    expect(activityWatchMocks.detachLiveImObserverSession).not.toHaveBeenCalled();

    // Unmounting while on live_im (im-3, no runtimeSessionId) MUST detach im-3!
    unmount();
    expect(activityWatchMocks.detachLiveImObserverSession).toHaveBeenCalledTimes(1);
    expect(activityWatchMocks.detachLiveImObserverSession).toHaveBeenCalledWith(
      "im-3",
      "default",
    );
  });

  it("P0-1: detaches if session upgrades local -> live_im before leaving, and skips detach if live_im -> detached", () => {
    const wrapper = makeWrapper();
    const { rerender, unmount } = renderHook(
      (props: UseDetailH232ControlsInput) => useDetailH232Controls(props),
      {
        wrapper,
        initialProps: baseProps({
          sessionId: "im-4",
          runtimeSessionId: "im-4",
          runtimeSurfaceMode: undefined,
        }),
      },
    );

    // Cold attach resolves surface mode to live_im on same session
    rerender(
      baseProps({
        sessionId: "im-4",
        runtimeSessionId: "rt-im-4",
        runtimeSurfaceMode: "live_im",
      }),
    );
    expect(activityWatchMocks.detachLiveImObserverSession).not.toHaveBeenCalled();

    // Navigating away detaches rt-im-4
    rerender(
      baseProps({
        sessionId: "im-5",
        runtimeSessionId: "im-5",
        runtimeSurfaceMode: "live_im",
      }),
    );
    expect(activityWatchMocks.detachLiveImObserverSession).toHaveBeenCalledTimes(1);
    expect(activityWatchMocks.detachLiveImObserverSession).toHaveBeenCalledWith(
      "rt-im-4",
      "default",
    );

    activityWatchMocks.detachLiveImObserverSession.mockClear();

    // Session transitions live_im -> detached before unmount -> should NOT send detach
    rerender(
      baseProps({
        sessionId: "im-5",
        runtimeSessionId: "im-5",
        runtimeSurfaceMode: "detached",
      }),
    );
    unmount();
    expect(activityWatchMocks.detachLiveImObserverSession).not.toHaveBeenCalled();
  });

  it("P1-1: disables edit/regenerate/fork/rewind timeline actions when composerLocked is true", () => {
    const wrapper = makeWrapper();
    const rawActions = {
      capabilities: { edit: true, regenerate: true, fork: true, rewind: true },
      busy: false,
      isBotChat: false,
      busyMessageId: null,
      onEditResend: vi.fn(),
      onRegenerate: vi.fn(),
      onFork: vi.fn(),
      onRewind: vi.fn(),
      onOpenCheckpoints: vi.fn(),
    };

    const { result, rerender } = renderHook(
      ({ mode }: { mode: SessionSurfaceMode }) => {
        const h232 = useDetailH232Controls(
          baseProps({ runtimeSurfaceMode: mode }),
        );
        return {
          locked: h232.composerLocked,
          guarded: h232.guardTimelineActions(rawActions),
        };
      },
      { wrapper, initialProps: { mode: "live_im" as SessionSurfaceMode } },
    );

    expect(result.current.locked).toBe(true);
    expect(result.current.guarded.capabilities).toEqual({
      edit: false,
      regenerate: false,
      fork: false,
      rewind: false,
    });
    expect(result.current.guarded.onEditResend).toBeUndefined();
    expect(result.current.guarded.onRegenerate).toBeUndefined();
    expect(result.current.guarded.onFork).toBeUndefined();
    expect(result.current.guarded.onRewind).toBeUndefined();
    expect(result.current.guarded.onOpenCheckpoints).toBe(rawActions.onOpenCheckpoints);

    act(() => {
      rerender({ mode: "detached" });
    });
    expect(result.current.locked).toBe(false);
    expect(result.current.guarded).toBe(rawActions);
  });
});
