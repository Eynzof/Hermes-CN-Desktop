// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Provider, createStore } from "jotai";
import type { PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HermesUIMessage, MessagesResponse } from "@hermes/protocol";
import { mergeHermesUIMessages } from "@/components/chat/message-adapter";
import { GatewayRpcError } from "@/lib/gateway-client";
import { pickedEffortsAtom } from "@/lib/reasoning-effort";
import { rememberSessionMapping } from "@/lib/session-map";
import { activeProfileAtom } from "@/stores/ui";
import { applyGatewayEventAtom, chatRuntimeBySessionAtom, markSessionInterruptedAtom } from "@/stores/chat";
import { readSessionRouteFromStore } from "@/stores/session-route";
import { STOP_WAIT_MS, stoppingTurnsAtom } from "@/stores/stopping-turn";
import { useGateway } from "./use-gateway";

const { gatewayRequest, mockFlags } = vi.hoisted(() => ({
  gatewayRequest: vi.fn().mockResolvedValue({}),
  mockFlags: { isCanonicalGateway: false, supportsRouteGuard: false },
}));
vi.mock("@/lib/gateway-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gateway-client")>();
  return {
    ...actual,
    getGatewayClient: () => ({
      state: "idle", enableAutoReconnect: vi.fn(), disableAutoReconnect: vi.fn(),
      onState: () => () => {}, onAny: () => () => {}, on: () => () => {},
      get isCanonicalGateway() { return mockFlags.isCanonicalGateway; },
      get supportsRouteGuard() { return mockFlags.supportsRouteGuard; },
      hasCapability: (name: string) => name === "route-guard-v1" && mockFlags.supportsRouteGuard,
      request: gatewayRequest,
    }),
  };
});

afterEach(() => {
  cleanup();
  mockFlags.isCanonicalGateway = false;
  mockFlags.supportsRouteGuard = false;
});
const persistentId = "20260920_190620_42043f";
const gatewayId = "gateway-resumed-profile";
const profile = "legacy070-mac-profile";
const historyKey = ["session-messages", profile, persistentId];
const storedTurn = (id: number, now: number): HermesUIMessage[] => [
  { id: `stored-${id}`, sessionId: persistentId, role: "user", createdAt: now, status: "complete", parts: [{ type: "text", text: "Same question" }], metadata: { persistedId: id } },
  { id: `stored-${id + 1}`, sessionId: persistentId, role: "assistant", createdAt: now + 1000, status: "complete", parts: [{ type: "text", text: "Same answer" }], metadata: { persistedId: id + 1 } },
];
const response = (messages: HermesUIMessage[]): MessagesResponse => ({ session_id: persistentId, messages: [], ui_messages: messages });

function setup() {
  const store = createStore();
  store.set(activeProfileAtom, profile);
  rememberSessionMapping(gatewayId, persistentId);
  const queryClient = new QueryClient();
  const old = storedTurn(1, 100_000);
  queryClient.setQueryData(historyKey, response(old));
  // Same numeric IDs in another profile/session must not supply this boundary.
  queryClient.setQueryData(["session-messages", "default", persistentId], response(storedTurn(91, 100_000)));
  queryClient.setQueryData(["session-messages", profile, "another-session"], response(storedTurn(81, 100_000)));
  const wrapper = ({ children }: PropsWithChildren) => (
    <Provider store={store}><QueryClientProvider client={queryClient}>{children}</QueryClientProvider></Provider>
  );
  const hook = renderHook(() => useGateway(), { wrapper });
  const messages = () => store.get(chatRuntimeBySessionAtom)[gatewayId]!.messages;
  const complete = () => store.set(applyGatewayEventAtom, {
    type: "message.complete", session_id: gatewayId, payload: { text: "Same answer", status: "complete" },
  });
  return { ...hook, store, queryClient, old, messages, complete };
}

describe("submitted prompt history boundary", () => {
  it("会话繁忙时只提交一次，不发出自动中断请求", async () => {
    const { result } = setup();
    gatewayRequest.mockClear();
    gatewayRequest.mockImplementationOnce(async () => { throw Error("session busy"); });
    let failure: unknown;
    await act(async () => {
      try { await result.current.sendPrompt(gatewayId, "第二条消息"); }
      catch (error) { failure = error; }
    });
    expect(gatewayRequest.mock.calls.map(([method]) => method)).toEqual(["prompt.submit"]);
    expect(failure).toBeInstanceOf(Error);
  });

  it("keeps an identical old turn intact until the resumed session's new turn is persisted", () => {
    const { result, messages, old, complete } = setup();
    act(() => { result.current.beginPrompt(gatewayId, "Same question", 200_000); complete(); });
    expect(messages()[0]?.metadata?.historyBoundaryId).toBe("stored-2");
    const before = mergeHermesUIMessages(old, messages());
    expect(before).toEqual([...old, ...messages()]);

    const persisted = [...old, ...storedTurn(3, 200_000)];
    const after = mergeHermesUIMessages(persisted, messages());
    expect(after).toHaveLength(4);
    expect(after.slice(0, 2)).toEqual(old);
    expect(after[2]?.metadata?.persistedId).toBe(3);
    expect(after[3]?.metadata?.persistedId).toBe(4);
  });

  it("matches consecutive identical prompts in order while the message cache is unchanged", () => {
    const { result, messages, old, complete } = setup();
    act(() => { result.current.beginPrompt(gatewayId, "Same question", 200_000); complete(); });
    act(() => { result.current.beginPrompt(gatewayId, "Same question", 300_000); complete(); });
    expect(messages().filter((message) => message.role === "user").map((message) => message.metadata?.historyBoundaryId)).toEqual(["stored-2", "stored-2"]);
    const partial = mergeHermesUIMessages([...old, ...storedTurn(3, 200_000)], messages());
    expect(partial).toHaveLength(6);
    expect(partial.slice(0, 2)).toEqual(old);
    expect(partial[2]?.metadata?.persistedId).toBe(3);
    expect(partial[4]?.metadata?.persistedId).toBeUndefined();
    const completeHistory = mergeHermesUIMessages([...old, ...storedTurn(3, 200_000), ...storedTurn(5, 300_000)], messages());
    expect(completeHistory).toHaveLength(6);
    expect(completeHistory.map((message) => message.metadata?.persistedId)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("bounds an uncached first prompt before the following prompt's known history", () => {
    const { result, messages, queryClient, complete } = setup();
    queryClient.removeQueries({ queryKey: historyKey, exact: true });
    act(() => { result.current.beginPrompt(gatewayId, "Same question", 100_000); complete(); });
    expect(messages()[0]?.metadata?.historyBoundaryId).toBeUndefined();

    const firstTurn = storedTurn(1, 100_000);
    queryClient.setQueryData(historyKey, response(firstTurn));
    act(() => { result.current.beginPrompt(gatewayId, "Same question", 200_000); complete(); });
    expect(messages()[2]?.metadata?.historyBoundaryId).toBe("stored-2");
    const before = mergeHermesUIMessages(firstTurn, messages());
    expect(before).toHaveLength(4);
    expect(before.map((message) => message.metadata?.persistedId)).toEqual([1, 2, undefined, undefined]);

    const after = mergeHermesUIMessages([...firstTurn, ...storedTurn(3, 200_000)], messages());
    expect(after).toHaveLength(4);
    expect(after.map((message) => message.metadata?.persistedId)).toEqual([1, 2, 3, 4]);
    expect(after.map((message) => message.createdAt)).toEqual([100_000, 100_000, 200_000, 200_000]);
  });

  it("captures the latest boundary when continuing after a stopped turn", async () => {
    const { result, messages, store, queryClient } = setup();
    act(() => result.current.beginPrompt(gatewayId, "Same question", 200_000));
    act(() => store.set(markSessionInterruptedAtom, gatewayId));
    queryClient.setQueryData(historyKey, response([...storedTurn(1, 100_000), ...storedTurn(3, 200_000)]));
    await act(async () => { await result.current.sendPrompt(gatewayId, "Same question"); });
    const users = messages().filter((message) => message.role === "user");
    expect(users.map((message) => message.metadata?.historyBoundaryId)).toEqual(["stored-2", "stored-4"]);
  });
});

describe("会话切换模型后发送首条消息", () => {
  it("收到切换确认即可继续，界面仍可刷新", async () => {
    const { result, queryClient } = setup();
    let release!: () => void;
    const slowView = new Promise<void>(resolve => { release = resolve; });
    const refresh = vi.spyOn(queryClient, "invalidateQueries").mockReturnValue(slowView);
    try {
      await result.current.setSessionModel(gatewayId, "trial/maple", "nous");
      expect(refresh.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([["sessions"], ["session"], ["model-info"]]);
    } finally {
      release();
      refresh.mockRestore();
    }
  });

  it("模型切换失败时向调用方返回错误", async () => {
    const { result, queryClient } = setup();
    const refresh = vi.spyOn(queryClient, "invalidateQueries");
    gatewayRequest.mockRejectedValueOnce(new Error("model rejected"));
    await expect(result.current.setSessionModel(gatewayId, "trial/maple", "nous")).rejects.toThrow("model rejected");
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("停止后发送", () => {
  it.each(["message.complete", "error"] as const)("等待同一会话的 %s 后只发一次排队请求", async (type) => {
    const { result, store } = setup();
    await act(async () => { await result.current.interruptSession(gatewayId); });
    gatewayRequest.mockClear();
    let sending!: Promise<void>;
    act(() => { sending = result.current.sendPrompt(gatewayId, "下一条"); });
    act(() => { store.set(applyGatewayEventAtom, { type, session_id: "other", payload: {} }); });
    expect(gatewayRequest).not.toHaveBeenCalled();
    await act(async () => {
      store.set(applyGatewayEventAtom, { type, session_id: gatewayId, payload: {} });
      await sending;
    });
    expect(gatewayRequest.mock.calls.filter(([method]) => method === "prompt.submit")).toEqual([
      ["prompt.submit", { session_id: gatewayId, text: "下一条", queued: true, client_message_id: expect.any(String) }, undefined],
    ]);
    expect(gatewayRequest.mock.calls.some(([method]) => method === "session.steer")).toBe(false);
    expect(store.get(stoppingTurnsAtom)[gatewayId]).toBeUndefined();
  });

  it("retryNowSession calls session.retry_now and gracefully degrades on -32601 method-not-found", async () => {
    const { result, store } = setup();
    gatewayRequest.mockResolvedValueOnce({ ok: true, woke: true });
    const woke = await result.current.retryNowSession(gatewayId);
    expect(woke).toEqual({ ok: true, woke: true });
    expect(gatewayRequest).toHaveBeenCalledWith(
      "session.retry_now",
      { session_id: gatewayId },
      { timeoutMs: 10_000 },
    );

    const notFound = Object.assign(new Error("method not found: session.retry_now"), { code: -32601 });
    gatewayRequest.mockRejectedValueOnce(notFound);
    const degraded = await result.current.retryNowSession(gatewayId);
    expect(degraded).toEqual({ ok: false, woke: false, unsupported: true });
    expect(store.get(chatRuntimeBySessionAtom)[gatewayId]?.streamStatus).not.toBe("error");
  });

  it("缺少结束事件时有界等待，新回合开始后恢复常规发送", async () => {
    vi.useFakeTimers();
    try {
      const { store, result } = setup();
      await act(async () => { await result.current.interruptSession(gatewayId); });
      await act(async () => {
        const sending = result.current.sendPrompt(gatewayId, "超时后排队");
        await vi.advanceTimersByTimeAsync(STOP_WAIT_MS);
        await sending;
      });
      expect(gatewayRequest).toHaveBeenCalledWith("prompt.submit", { session_id: gatewayId, text: "超时后排队", queued: true }, undefined);
      act(() => { store.set(applyGatewayEventAtom, { type: "message.start", session_id: gatewayId, payload: {} }); });
      expect(store.get(stoppingTurnsAtom)[gatewayId]).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

it("设置思考强度不等会话详情刷新：新对话的详情还不存在，等它会卡住首条消息", async () => {
  const { result, store, queryClient } = setup();
  const refresh = vi.spyOn(queryClient, "invalidateQueries").mockReturnValue(new Promise<void>(() => {}));
  await act(async () => { await result.current.setSessionReasoningEffort(gatewayId, "low"); });
  expect(refresh).toHaveBeenCalledWith({ queryKey: ["session"] });
  expect(store.get(pickedEffortsAtom)).toEqual({ [gatewayId]: "low" });
});

describe("setSessionModel 幽灵模型竞态防护", () => {
  type CoreRaceMode = "new-build-raced-old-model" | "build-not-started" | "reopened-stored-model";

  function installFakeCoreSession(mode: CoreRaceMode) {
    const defaultModel = "model-a --provider provider-a";
    const storedModel = "model-a --provider provider-a";
    const state = {
      pinnedModel: null as string | null,
      buildStarted: false,
      buildDone: false,
      inFlightModel: null as string | null,
      liveAgentModel: null as string | null,
      pendingModelSwitch: null as string | null,
    };

    const startBuild = () => {
      if (state.buildStarted) return;
      state.buildStarted = true;
      state.inFlightModel = mode === "reopened-stored-model"
        ? storedModel
        : (state.pinnedModel ?? defaultModel);
    };

    gatewayRequest.mockReset().mockImplementation(async (method: string, params?: Record<string, unknown>) => {
      if (method === "image.detach") {
        startBuild();
        return { detached: false };
      }
      if (method === "config.set" && params?.key === "model") {
        const pick = String(params.value ?? "");
        if (state.buildStarted && !state.buildDone) {
          // Simulates Core P-095: first repeat during an in-flight build queues the pick
          // with `deferred: false` when the pinned override matches; a second repeat waits
          // for the build to finish and switches the constructed agent live.
          if (!state.pendingModelSwitch && state.pinnedModel === pick) {
            state.pendingModelSwitch = pick;
            return {
              key: "model",
              value: "model-b",
              warning: "",
              confirm_required: false,
              confirm_message: "",
              scope: "session",
              deferred: false,
            };
          }
          state.buildDone = true;
          state.liveAgentModel = state.inFlightModel;
          state.liveAgentModel = pick;
          state.pendingModelSwitch = null;
          return {
            key: "model",
            value: "model-b",
            warning: "",
            confirm_required: false,
            confirm_message: "",
            scope: "session",
          };
        }
        if (state.liveAgentModel !== null) {
          state.liveAgentModel = pick;
          state.pendingModelSwitch = null;
          return {
            key: "model",
            value: "model-b",
            warning: "",
            confirm_required: false,
            confirm_message: "",
            scope: "session",
          };
        }
        if (mode === "new-build-raced-old-model") {
          // Pre-warm timer fires between Core's build-in-flight check and writing the pick.
          state.buildStarted = true;
          state.inFlightModel = defaultModel;
        }
        state.pinnedModel = pick;
        return {
          key: "model",
          value: "model-b",
          warning: "",
          confirm_required: false,
          confirm_message: "",
          scope: "session",
        };
      }
      return {};
    });

    const effectiveModelAtTurnStart = () => {
      if (!state.buildStarted) startBuild();
      if (!state.buildDone) {
        state.buildDone = true;
        state.liveAgentModel = state.inFlightModel;
      }
      if (state.pendingModelSwitch) {
        state.liveAgentModel = state.pendingModelSwitch;
        state.pendingModelSwitch = null;
      }
      return state.liveAgentModel;
    };

    return { state, effectiveModelAtTurnStart };
  }

  it.each([
    ["新对话构建抢先读到旧模型", "new-build-raced-old-model"],
    ["新对话构建尚未开始", "build-not-started"],
    ["重新打开的旧对话按存档旧模型构建", "reopened-stored-model"],
  ] as const)("%s：返回时 live agent 已建成并切换到所选模型", async (_label, mode) => {
    const { result } = setup();
    const { state, effectiveModelAtTurnStart } = installFakeCoreSession(mode);

    const settled = await result.current.setSessionModel(gatewayId, "model-b", "provider-b");

    expect(settled.value).toBe("model-b");
    expect(state.buildStarted).toBe(true);
    expect(state.buildDone).toBe(true);
    expect(state.liveAgentModel).toBe("model-b --provider provider-b");
    expect(state.pendingModelSwitch).toBeNull();
    expect(effectiveModelAtTurnStart()).toBe("model-b --provider provider-b");
  });

  it("需要确认时只发一次 config.set，不触发建构也不刷新缓存", async () => {
    const { result, queryClient } = setup();
    const refresh = vi.spyOn(queryClient, "invalidateQueries");
    gatewayRequest.mockReset().mockResolvedValueOnce({
      key: "model",
      value: "model-b",
      warning: "expensive model",
      confirm_required: true,
      confirm_message: "confirm expensive model",
      scope: "session",
    });

    const res = await result.current.setSessionModel(gatewayId, "model-b", "provider-b");

    expect(res.confirm_required).toBe(true);
    expect(gatewayRequest.mock.calls.map(([method]) => method)).toEqual(["config.set"]);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("会话繁忙已延迟（deferred: true）时只发一次 config.set", async () => {
    const { result, queryClient } = setup();
    const refresh = vi.spyOn(queryClient, "invalidateQueries");
    gatewayRequest.mockReset().mockResolvedValueOnce({
      key: "model",
      value: "model-b",
      warning: "",
      confirm_required: false,
      deferred: true,
      scope: "session",
    });

    const res = await result.current.setSessionModel(gatewayId, "model-b", "provider-b");

    expect(res.deferred).toBe(true);
    expect(gatewayRequest.mock.calls.map(([method]) => method)).toEqual(["config.set"]);
    expect(refresh).toHaveBeenCalled();
  });

  it("deferred: false 补调遇 5032 构建超时时回退为排队结果并保留首次 warning", async () => {
    const { result, queryClient } = setup();
    const refresh = vi.spyOn(queryClient, "invalidateQueries");
    gatewayRequest.mockReset()
      .mockResolvedValueOnce({
        key: "model",
        value: "model-b",
        warning: "first-call warning",
        confirm_required: false,
        scope: "session",
      })
      .mockRejectedValueOnce(new Error("detach ignored"))
      .mockResolvedValueOnce({
        key: "model",
        value: "model-b",
        warning: "",
        confirm_required: false,
        deferred: false,
        scope: "session",
      })
      .mockRejectedValueOnce(new GatewayRpcError(5032, "agent is still starting"));

    const res = await result.current.setSessionModel(gatewayId, "model-b", "provider-b");

    expect(gatewayRequest.mock.calls.map(([method]) => method)).toEqual([
      "config.set",
      "image.detach",
      "config.set",
      "config.set",
    ]);
    expect(res.deferred).toBe(false);
    expect(res.warning).toBe("first-call warning");
    expect(refresh).toHaveBeenCalled();
  });

  it("deferred: false 补调遇非 5032 错误时照常抛出", async () => {
    const { result, queryClient } = setup();
    const refresh = vi.spyOn(queryClient, "invalidateQueries");
    gatewayRequest.mockReset()
      .mockResolvedValueOnce({
        key: "model",
        value: "model-b",
        warning: "",
        confirm_required: false,
        scope: "session",
      })
      .mockResolvedValueOnce({ detached: false })
      .mockResolvedValueOnce({
        key: "model",
        value: "model-b",
        warning: "",
        confirm_required: false,
        deferred: false,
        scope: "session",
      })
      .mockRejectedValueOnce(new GatewayRpcError(5001, "provider failed"));

    await expect(result.current.setSessionModel(gatewayId, "model-b", "provider-b")).rejects.toThrow("provider failed");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("二次 config.set 未返回 warning 时保留首次 warning", async () => {
    const { result } = setup();
    gatewayRequest.mockReset()
      .mockResolvedValueOnce({
        key: "model",
        value: "model-b",
        warning: "context limit adjusted",
        confirm_required: false,
        scope: "session",
      })
      .mockResolvedValueOnce({ detached: false })
      .mockResolvedValueOnce({
        key: "model",
        value: "model-b",
        warning: "",
        confirm_required: false,
        scope: "session",
      });

    const res = await result.current.setSessionModel(gatewayId, "model-b", "provider-b");

    expect(gatewayRequest.mock.calls.map(([method]) => method)).toEqual([
      "config.set",
      "image.detach",
      "config.set",
    ]);
    expect(res.warning).toBe("context limit adjusted");
  });

  it("Canonical 网关模式下切模型只发 1 次结构化 config.set（不双发、不发 image.detach）并同步权威 RouteView", async () => {
    mockFlags.isCanonicalGateway = true;
    mockFlags.supportsRouteGuard = true;
    const { result, store } = setup();
    const wireRoute = {
      model: "qwen3:32b",
      provider: "custom:strata",
      source: "session_pick" as const,
      revision: 8,
      token: "rt1:88888888888888888888888888888888",
      pending: null,
      conflict: null,
    };
    gatewayRequest.mockReset().mockResolvedValueOnce({
      key: "model",
      value: "qwen3:32b",
      confirm_required: false,
      route: wireRoute,
    });

    const settled = await result.current.setSessionModel(
      gatewayId,
      "qwen3:32b",
      "custom:strata",
      true,
      profile,
    );

    expect(settled.route).toEqual(wireRoute);
    // Strictly ONE call — zero double-fire so canonical confirm tokens are never consumed twice.
    expect(gatewayRequest.mock.calls).toHaveLength(1);
    expect(gatewayRequest).toHaveBeenCalledWith(
      "config.set",
      expect.objectContaining({
        session_id: gatewayId,
        key: "model",
        model: "qwen3:32b",
        provider: "custom:strata",
        confirm_expensive_model: true,
        profile,
      }),
    );
    const stored = readSessionRouteFromStore(store, profile, [gatewayId, persistentId]);
    expect(stored?.route).toEqual(wireRoute);
    expect(stored?.fromWireRouteView).toBe(true);
  });
});

it("adopting a draft keeps the close callback stable and a late close cannot clear the next active session", async () => {
  const { result } = setup();
  const close = result.current.closeSession;
  act(() => result.current.adoptCreatedSession("old"));
  expect(result.current.closeSession).toBe(close);
  let resolve!: () => void;
  gatewayRequest.mockImplementationOnce(() => new Promise<void>((done) => { resolve = done; }));
  const closing = close("old", profile);
  act(() => result.current.adoptCreatedSession("next"));
  await act(async () => { resolve(); await closing; });
  expect(result.current.gwSessionId).toBe("next");
});

it("omits empty attachments from sendPrompt params on canonical gateways while preserving non-empty attachments (R2 P0-1)", async () => {
  mockFlags.isCanonicalGateway = true;
  const { result } = setup();
  gatewayRequest.mockClear();

  const submitPayloads = () =>
    gatewayRequest.mock.calls
      .filter(([method]) => method === "prompt.submit")
      .map(([, params]) => params as Record<string, unknown>);

  await act(async () => {
    await result.current.sendPrompt(gatewayId, "plain text", { submissionId: "sub-plain" });
  });
  expect(submitPayloads().at(-1)).toMatchObject({
    session_id: gatewayId,
    text: "plain text",
    client_message_id: "sub-plain",
  });
  expect(submitPayloads().at(-1)).not.toHaveProperty("attachments");

  await act(async () => {
    await result.current.sendPrompt(gatewayId, "explicit empty", { submissionId: "sub-empty", attachments: [] });
  });
  expect(submitPayloads().at(-1)).not.toHaveProperty("attachments");

  await act(async () => {
    await result.current.sendPrompt(gatewayId, "mixed empty + image", {
      submissionId: "sub-mixed",
      attachments: [],
      images: ["/tmp/uploads/shot.webp"],
    });
  });
  expect(submitPayloads().at(-1)).toMatchObject({ images: ["/tmp/uploads/shot.webp"] });
  expect(submitPayloads().at(-1)).not.toHaveProperty("attachments");

  const media = [{ path: "/tmp/uploads/demo.webp", mime: "image/webp" }];
  await act(async () => {
    await result.current.sendPrompt(gatewayId, "with media", { submissionId: "sub-media", attachments: media });
  });
  expect(submitPayloads().at(-1)).toMatchObject({ attachments: media });
});
