// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { PropsWithChildren } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueuePanel } from "@/components/composer/queue-panel";
import {
  __clearRecordedPromptsForTests,
  getRecordedPromptForSession,
  recordLastSubmittedPrompt,
} from "@/lib/retry-last-prompt";
import { RouteMismatchError } from "@/lib/session-route";
import {
  enqueueQueuedPrompt,
  rebindQueuedPromptsRoute,
  removeQueuedPrompt,
} from "@/stores/composer-queue";
import { promptNoticeKey, promptNoticesAtom } from "@/stores/prompt-recovery";
import { isSessionArchivedInCache, useDetailSendQueue } from "./use-detail-send-queue";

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

  it("P0-5 & P1-5: passes ownerProfile on immediate steer, blocks steer & disables QueuePanel button while drifted/unbound, isolates retry-last-prompt by profile, and clears stale busy notices on settlement", async () => {
    const store = createStore();
    const wrapper = ({ children }: PropsWithChildren) => <Provider store={store}>{children}</Provider>;
    const redirectSession = vi.fn().mockResolvedValue("redirected");
    const submitPayload = vi.fn().mockResolvedValue(undefined);

    // 1. P0-5 retry-last-prompt isolation across equal session IDs in chief vs cfo.
    __clearRecordedPromptsForTests();
    recordLastSubmittedPrompt(
      ["dup-sess"],
      {
        text: "cfo prompt",
        attachments: [{ id: "cfo-a", kind: "file", name: "doc.md", source: "path", path: "/cfo/doc.md", status: "ready" }],
      },
      "cfo",
    );
    recordLastSubmittedPrompt(
      ["dup-sess"],
      {
        text: "chief prompt",
        attachments: [{ id: "chief-a", kind: "file", name: "plan.md", source: "path", path: "/chief/plan.md", status: "ready" }],
      },
      "chief",
    );
    expect(getRecordedPromptForSession(["dup-sess"], "chief")?.attachments[0]?.path).toBe("/chief/plan.md");
    expect(getRecordedPromptForSession(["dup-sess"], "cfo")?.attachments[0]?.path).toBe("/cfo/doc.md");

    // 2. Drifted/unbound busy queue entry blocks immediate steer AND disables QueuePanel sendNow button.
    const entry = enqueueQueuedPrompt(
      QUEUE_KEY,
      {
        text: "steer me safely",
        attachments: [],
        ownerProfile: "chief",
        routeToken: "rt1:11111111111111111111111111111111",
        routeModel: "model-a",
      },
      5000,
    )!;
    trackedIds.push(entry.id);

    // Seed a stale busy retry notice bound to entry.id (P1-5).
    const noticeKey = promptNoticeKey("chief", "sess-q", "live-user-1");
    store.set(promptNoticesAtom, {
      [noticeKey]: {
        profile: "chief",
        sessionId: "sess-q",
        queuedEntryId: entry.id,
        messageId: "live-user-1",
        text: "steer me safely",
        status: "unsent",
        reason: "session busy",
        check: vi.fn(),
        resend: vi.fn(),
        refreshAfterTurn: vi.fn().mockResolvedValue(undefined),
      },
    });

    type Props = { token: string; model: string };
    const { result, rerender } = renderHook(
      ({ token, model }: Props) =>
        useDetailSendQueue({
          queueKey: QUEUE_KEY,
          taskId: "sess-q",
          ownerProfile: "chief",
          runtimeSessionId: "gw-chief",
          runtimeIsBusy: true,
          normalCompletions: 0,
          enabledSkillNames: [],
          supportsRouteGuard: true,
          currentRouteToken: token,
          currentRouteModel: model,
          submitPayload,
          redirectSession,
          timelineRef: { current: null },
          onPrefillQueuedEntry: vi.fn(),
        }),
      {
        initialProps: { token: "rt1:22222222222222222222222222222222", model: "model-b" },
        wrapper,
      },
    );

    // While drifted (entry has tok-1, current has tok-2): QueuePanel disables "立即发送" and steerQueuedEntry refuses to call redirectSession!
    render(
      <QueuePanel
        entries={result.current.queuedPrompts}
        busy
        editingId={null}
        routeDriftHold={result.current.routeDriftHold}
        onSendNow={result.current.onQueueSendNow}
        onEdit={result.current.onQueueEdit}
        onDelete={result.current.onQueueDelete}
      />,
    );
    expect((screen.getByRole("button", { name: "立即发送这条排队消息" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      result.current.onQueueSendNow(entry.id);
    });
    expect(redirectSession).not.toHaveBeenCalled();
    expect(result.current.queuedPrompts).toHaveLength(1);

    // Once routes align, immediate steer passes explicit ownerProfile="chief" AND clears the stale busy notice (P0-5 & P1-5)!
    rerender({ token: "rt1:11111111111111111111111111111111", model: "model-a" });
    await act(async () => {
      result.current.onQueueSendNow(entry.id);
    });
    expect(redirectSession).toHaveBeenCalledWith("gw-chief", "steer me safely", "chief");
    expect(result.current.queuedPrompts).toHaveLength(0);
    expect(store.get(promptNoticesAtom)[noticeKey]).toBeUndefined();
  });

  it("P1-5: blocks immediate steer (session.redirect) and disables QueuePanel sendNow when currentRouteToken is absent (awaiting_confirm)", async () => {
    const store = createStore();
    const wrapper = ({ children }: PropsWithChildren) => <Provider store={store}>{children}</Provider>;
    const redirectSession = vi.fn().mockResolvedValue("redirected");

    const entry = enqueueQueuedPrompt(
      QUEUE_KEY,
      {
        text: "blocked during awaiting_confirm",
        attachments: [],
        ownerProfile: "chief",
        routeToken: "rt1:11111111111111111111111111111111",
        routeModel: "model-a",
      },
      6000,
    )!;
    trackedIds.push(entry.id);

    const { result } = renderHook(
      () =>
        useDetailSendQueue({
          queueKey: QUEUE_KEY,
          taskId: "sess-q",
          ownerProfile: "chief",
          runtimeSessionId: "gw-chief",
          runtimeIsBusy: true,
          normalCompletions: 0,
          enabledSkillNames: [],
          supportsRouteGuard: true,
          currentRouteToken: undefined, // awaiting_confirm clears expectedRouteToken
          currentRouteModel: "expensive-b",
          submitPayload: vi.fn().mockResolvedValue(undefined),
          redirectSession,
          timelineRef: { current: null },
          onPrefillQueuedEntry: vi.fn(),
        }),
      { wrapper },
    );

    expect(result.current.routeDriftHold).toMatchObject({ awaitingConfirm: true });
    render(
      <QueuePanel
        entries={result.current.queuedPrompts}
        busy
        editingId={null}
        routeDriftHold={result.current.routeDriftHold}
        onSendNow={result.current.onQueueSendNow}
        onEdit={result.current.onQueueEdit}
        onDelete={result.current.onQueueDelete}
      />,
    );
    expect((screen.getByRole("button", { name: "立即发送这条排队消息" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: /改用 .* 继续发送/ })).toBeNull();

    await act(async () => {
      result.current.onQueueSendNow(entry.id);
    });
    expect(redirectSession).not.toHaveBeenCalled();
    expect(result.current.queuedPrompts).toHaveLength(1);
    expect(result.current.drainError).toContain("尚未确认");
  });

  it("1.12c: automatically unarchives archived sessions on direct idle send, queued drain, and steer while keeping active sessions untouched", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["session", "work", "sess-arch"], {
      id: "sess-arch",
      title: "归档旧对话",
      archived: true,
    });
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    const unarchiveSession = vi.fn().mockResolvedValue(undefined);
    const submitPayload = vi.fn().mockResolvedValue(undefined);
    const redirectSession = vi.fn().mockResolvedValue("redirected");

    const wrapper = ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );

    type Props = { busy: boolean; taskId: string };
    const { result, rerender } = renderHook(
      ({ busy, taskId }: Props) =>
        useDetailSendQueue({
          queueKey: `work:${taskId}`,
          taskId,
          ownerProfile: "work",
          runtimeSessionId: `gw-${taskId}`,
          runtimeIsBusy: busy,
          normalCompletions: 0,
          enabledSkillNames: [],
          unarchiveSession,
          submitPayload,
          redirectSession,
          timelineRef: { current: null },
          onPrefillQueuedEntry: vi.fn(),
        }),
      { initialProps: { busy: false, taskId: "sess-arch" }, wrapper },
    );

    expect(result.current.isArchived).toBe(true);
    expect(unarchiveSession).not.toHaveBeenCalled();

    // Direct idle send starts a turn (busy: false -> true) -> auto-unarchive fires once
    await act(async () => {
      rerender({ busy: true, taskId: "sess-arch" });
    });
    expect(unarchiveSession).toHaveBeenCalledTimes(1);
    expect(unarchiveSession).toHaveBeenCalledWith({ id: "sess-arch", profile: "work" });
    expect(result.current.isArchived).toBe(false);
    expect((qc.getQueryData(["session", "work", "sess-arch"]) as { archived?: boolean })?.archived).toBe(false);
    expect(invalidateSpy).toHaveBeenCalled();

    // Switching to an active (non-archived) session must never call unarchive
    qc.setQueryData(["session", "work", "sess-live"], {
      id: "sess-live",
      title: "活跃对话",
      archived: false,
    });
    await act(async () => {
      rerender({ busy: false, taskId: "sess-live" });
    });
    await act(async () => {
      rerender({ busy: true, taskId: "sess-live" });
    });
    expect(unarchiveSession).toHaveBeenCalledTimes(1);
  });

  it("1.12c: auto-unarchives on queued drain and surfaces unarchive error without blocking message submission", async () => {
    const unarchiveSession = vi.fn().mockRejectedValue(new Error("archive api timeout"));
    const submitPayload = vi.fn().mockResolvedValue(undefined);
    const entry = enqueueQueuedPrompt(
      QUEUE_KEY,
      {
        text: "reply to archived session",
        attachments: [],
        ownerProfile: "test-profile",
        routeToken: "rt1:11111111111111111111111111111111",
      },
      7000,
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
        isArchived: true,
        unarchiveSession,
        submitPayload,
        redirectSession: vi.fn().mockResolvedValue("rejected"),
        timelineRef: { current: null },
        onPrefillQueuedEntry: vi.fn(),
      }),
    );

    await act(async () => {
      result.current.onQueueSendNow(entry.id);
    });

    expect(unarchiveSession).toHaveBeenCalledWith({ id: "sess-q", profile: "test-profile" });
    expect(submitPayload).toHaveBeenCalledTimes(1);
    expect(result.current.queuedPrompts).toHaveLength(0);
    expect(result.current.unarchiveError).toContain("恢复已归档对话失败");
  });

  it("P0-4: isSessionArchivedInCache stays strictly profile-scoped and never mistakes active sessions for archived sibling-profile duplicates", () => {
    const prevRuntime = (window as any).__HERMES_RUNTIME__;
    (window as any).__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "managed",
      currentProfile: "default",
    };

    try {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      // Sibling profile "work" has an archived session with the same id "dup-1"
      qc.setQueryData(["sessions", "work", 50, 0, "all"], {
        sessions: [{ id: "dup-1", profile: "work", archived: true }],
        total: 1,
        limit: 50,
        offset: 0,
      });
      // Active profile "default" has no archived marker for "dup-1"
      expect(isSessionArchivedInCache(qc, "dup-1", "default")).toBe(false);
      expect(isSessionArchivedInCache(qc, "dup-1", "work")).toBe(true);

      // Even if a stale "all" cache in "work" says archived:true, presence in "work" active list proves live
      qc.setQueryData(["sessions", "work", 50, 0, "active"], {
        sessions: [{ id: "dup-1", profile: "work", archived: false }],
        total: 1,
        limit: 50,
        offset: 0,
      });
      expect(isSessionArchivedInCache(qc, "dup-1", "work")).toBe(false);
    } finally {
      (window as any).__HERMES_RUNTIME__ = prevRuntime;
    }
  });

  it("P1-2: reactively tracks re-archiving via query cache subscription and guards stale cross-session unarchive settlement", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["session", "work", "sess-re"], {
      id: "sess-re",
      title: "可二次归档对话",
      archived: false,
    });
    let rejectSlowUnarchive!: (err: Error) => void;
    const unarchiveSession = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectSlowUnarchive = reject;
          }),
      );

    const wrapper = ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );

    type Props = { busy: boolean; taskId: string };
    const { result, rerender } = renderHook(
      ({ busy, taskId }: Props) =>
        useDetailSendQueue({
          queueKey: `work:${taskId}`,
          taskId,
          ownerProfile: "work",
          runtimeSessionId: `gw-${taskId}`,
          runtimeIsBusy: busy,
          normalCompletions: 0,
          enabledSkillNames: [],
          unarchiveSession,
          submitPayload: vi.fn().mockResolvedValue(undefined),
          redirectSession: vi.fn().mockResolvedValue("redirected"),
          timelineRef: { current: null },
          onPrefillQueuedEntry: vi.fn(),
        }),
      { initialProps: { busy: false, taskId: "sess-re" }, wrapper },
    );

    expect(result.current.isArchived).toBe(false);

    // 1. Archive cache updates after mount -> isArchived flips reactively to true, send restores it
    act(() => {
      qc.setQueryData(["session", "work", "sess-re"], {
        id: "sess-re",
        title: "可二次归档对话",
        archived: true,
      });
    });
    expect(result.current.isArchived).toBe(true);

    await act(async () => {
      rerender({ busy: true, taskId: "sess-re" });
    });
    expect(unarchiveSession).toHaveBeenCalledTimes(1);
    expect(result.current.isArchived).toBe(false);

    // 2. Session settles and gets archived a second time -> next send auto-unarchives again;
    //    if user switches to sess-other before the slow failure settles, sess-other stays clean!
    rerender({ busy: false, taskId: "sess-re" });
    act(() => {
      qc.setQueryData(["session", "work", "sess-re"], {
        id: "sess-re",
        title: "可二次归档对话",
        archived: true,
      });
    });
    expect(result.current.isArchived).toBe(true);

    act(() => {
      rerender({ busy: true, taskId: "sess-re" });
    });
    expect(unarchiveSession).toHaveBeenCalledTimes(2);

    // Switch to another session while sess-re's unarchive is still pending
    rerender({ busy: false, taskId: "sess-other" });
    expect(result.current.isUnarchiving).toBe(false);

    await act(async () => {
      rejectSlowUnarchive(new Error("late failure for sess-re"));
      await Promise.resolve();
    });
    expect(result.current.unarchiveError).toBeUndefined();
    expect(result.current.isUnarchiving).toBe(false);
  });
});
