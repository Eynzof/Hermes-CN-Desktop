// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import type { PropsWithChildren } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GatewayRpcError } from "@/lib/gateway-client";
import { __resetAcceptedModelsForTests, ModelSelectionCancelled } from "@/lib/confirm-session-model";
import { promptNoticesAtom } from "@/stores/prompt-recovery";
import {
  readRouteMismatch,
  recordSessionRouteAtom,
  routeMismatchByKeyAtom,
} from "@/stores/session-route";
import { activeProfileAtom } from "@/stores/ui";
import { useCreateAndSendSession } from "./use-create-and-send-session";

const gateway = vi.hoisted(() => ({
  createSession: vi.fn(),
  adoptCreatedSession: vi.fn(),
  closeSession: vi.fn(),
  setSessionModel: vi.fn(),
  setSessionReasoningEffort: vi.fn(),
  beginPrompt: vi.fn(),
  failPrompt: vi.fn(),
  sendPrompt: vi.fn(),
  setSessionTitle: vi.fn(),
  dispatchCommand: vi.fn(),
  attachImage: vi.fn(),
  attachImageBytes: vi.fn(),
  attachFile: vi.fn(),
  detectDroppedPath: vi.fn(),
}));
vi.mock("@/hooks/use-gateway", () => ({ useGateway: () => gateway }));
const confirm = vi.hoisted(() => vi.fn());
vi.mock("@/lib/use-confirm", () => ({ useOptionalConfirm: () => ({ confirm }) }));

const routeDefault = {
  model: "default-m",
  provider: "openai",
  source: "profile_default" as const,
  revision: 1,
  token: "rt1:11111111111111111111111111111111",
  pending: null,
  conflict: null,
};

const routePro = {
  model: "pro",
  provider: "qa",
  source: "session_pick" as const,
  revision: 2,
  token: "rt1:22222222222222222222222222222222",
  pending: null,
  conflict: null,
};

const routeOther = {
  model: "model-b",
  provider: "anthropic",
  source: "session_pick" as const,
  revision: 3,
  token: "rt1:33333333333333333333333333333333",
  pending: null,
  conflict: null,
};

let store = createStore();

beforeEach(() => {
  vi.clearAllMocks();
  __resetAcceptedModelsForTests();
  store = createStore();
  store.set(activeProfileAtom, "default");
  gateway.createSession.mockImplementation(async () => {
    store.set(recordSessionRouteAtom, {
      profile: "default",
      sessionIds: ["new-session"],
      route: routeDefault,
      fromWireRouteView: true,
      origin: "rpc_create",
    });
    return "new-session";
  });
  gateway.closeSession.mockResolvedValue(undefined);
  gateway.sendPrompt.mockResolvedValue(undefined);
  gateway.setSessionTitle.mockResolvedValue("title");
});
afterEach(cleanup);
const wrapper = ({ children }: PropsWithChildren) => (
  <Provider store={store}><MemoryRouter>{children}</MemoryRouter></Provider>
);
const payload = { text: "保留这条草稿", attachments: [], modelSelection: { model: "pro", provider: "qa" } };

it.each([true, false])("受保护模型（P0-6）：session.create 不绕过守卫，先确认再打开/发送，接受=%s", async (accept) => {
  gateway.setSessionModel.mockImplementation(async (_id: string, _m: string, _p: string, confirmed?: boolean) =>
    confirmed ? { route: routePro } : { confirm_required: true, confirm_message: "价格说明" });
  let answer!: (value: boolean) => void;
  confirm.mockImplementationOnce(() => new Promise<boolean>((done) => { answer = done; }));
  const onBeforeOpen = vi.fn();
  const { result } = renderHook(() => useCreateAndSendSession(), { wrapper });

  let sendPromise!: Promise<string>;
  act(() => {
    sendPromise = result.current(payload, { updateAttachment: vi.fn() }, { onBeforeOpen });
  });

  // session.create MUST NOT receive unconfirmed non-default model/provider.
  await waitFor(() => expect(gateway.createSession).toHaveBeenCalledTimes(1));
  expect(gateway.createSession.mock.calls[0]?.[0]).not.toHaveProperty("model");
  expect(gateway.createSession.mock.calls[0]?.[0]).not.toHaveProperty("provider");

  // Confirmation modal fires BEFORE session opens or sends.
  await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ body: "价格说明" })));
  expect(onBeforeOpen).not.toHaveBeenCalled();
  expect(gateway.beginPrompt).not.toHaveBeenCalled();
  expect(gateway.adoptCreatedSession).not.toHaveBeenCalled();
  expect(gateway.sendPrompt).not.toHaveBeenCalled();

  if (accept) {
    await act(async () => {
      answer(true);
      expect(await sendPromise).toBe("new-session");
    });
    expect(onBeforeOpen).toHaveBeenCalledTimes(1);
    expect(gateway.adoptCreatedSession).toHaveBeenCalledWith("new-session");
    expect(gateway.sendPrompt).toHaveBeenCalledWith(
      "new-session",
      "保留这条草稿",
      expect.objectContaining({ expectedRoute: routePro.token }),
    );
    expect(gateway.closeSession).not.toHaveBeenCalled();
    expect(gateway.setSessionModel).toHaveBeenNthCalledWith(1, "new-session", "pro", "qa", undefined, "default");
    expect(gateway.setSessionModel).toHaveBeenNthCalledWith(2, "new-session", "pro", "qa", true, "default");
  } else {
    let rejected: unknown;
    await act(async () => {
      answer(false);
      try {
        await sendPromise;
      } catch (err) {
        rejected = err;
      }
    });
    expect(rejected).toBeInstanceOf(ModelSelectionCancelled);
    expect(onBeforeOpen).not.toHaveBeenCalled();
    expect(gateway.sendPrompt).not.toHaveBeenCalled();
    // Empty session is cleaned up so Home composer keeps the user's draft intact.
    expect(gateway.closeSession).toHaveBeenCalledWith("new-session", "default");
  }
});

it("默认模型漂移（P0-4）：Home 展示默认 A 但 session.create 回执实际为 B 时，不静默发送并打开 RouteMismatchBanner", async () => {
  gateway.createSession.mockImplementationOnce(async () => {
    store.set(recordSessionRouteAtom, {
      profile: "default",
      sessionIds: ["new-session"],
      route: routeOther,
      fromWireRouteView: true,
      origin: "rpc_create",
    });
    return "new-session";
  });
  const onBeforeOpen = vi.fn();
  const { result } = renderHook(() => useCreateAndSendSession(), { wrapper });

  await act(async () => {
    await result.current(
      { text: "按默认模型发", attachments: [] },
      { updateAttachment: vi.fn() },
      { defaultModel: { model: "default-m", provider: "openai" }, onBeforeOpen },
    );
  });

  expect(onBeforeOpen).toHaveBeenCalledWith("new-session", expect.any(Object));
  expect(gateway.sendPrompt).not.toHaveBeenCalled();
  expect(readRouteMismatch(store.get(routeMismatchByKeyAtom), "default", ["new-session"])).toMatchObject({
    expectedModel: "default-m",
    actualRoute: routeOther,
    draft: { text: "按默认模型发" },
  });
});

it("首条发送冻结原始 token（不受 staging 期间 WS 漂移影响），且失败后切到 B 点重试转为 existing 语义、零反向 setSessionModel（P0-4）", async () => {
  gateway.setSessionModel.mockResolvedValue({ route: routePro });
  let drifted = false;
  gateway.attachFile.mockImplementation(async () => {
    if (!drifted) {
      drifted = true;
      // Simulate a live WS session.info pushing model-b mid-staging!
      store.set(recordSessionRouteAtom, {
        profile: "default",
        sessionIds: ["new-session"],
        route: routeOther,
        fromWireRouteView: true,
        origin: "ws_event",
      });
    }
    return { attached: true, path: "/tmp/doc.md", name: "doc.md", display_name: "doc.md", size: 8 };
  });
  gateway.sendPrompt
    .mockRejectedValueOnce(new GatewayRpcError(4009, "session busy", { reason: "session_busy" }))
    .mockResolvedValueOnce(undefined);

  const { result } = renderHook(() => useCreateAndSendSession(), { wrapper });
  await act(async () => {
    await result.current(
      {
        text: "带附件首条",
        attachments: [
          { id: "att-1", kind: "file", name: "doc.md", source: "path", path: "/tmp/doc.md", status: "ready" },
        ],
        modelSelection: { model: "pro", provider: "qa" },
      },
      { updateAttachment: vi.fn() },
    );
  });

  // 1. Initial send MUST use the frozen routePro token (NOT routeOther that arrived during staging!).
  expect(gateway.sendPrompt).toHaveBeenNthCalledWith(
    1,
    "new-session",
    expect.stringContaining("带附件首条"),
    expect.objectContaining({ expectedRoute: routePro.token }),
  );
  // 2. First send failed after opening -> keep the session and recovery notice.
  expect(gateway.closeSession).not.toHaveBeenCalled();
  const notices = Object.values(store.get(promptNoticesAtom));
  expect(notices).toHaveLength(1);
  expect(gateway.setSessionModel).toHaveBeenCalledTimes(1);

  // 3. User switched session to routeOther (already in store), then clicks Retry ->
  // MUST freeze routeOther at click time (even if WS drifts to C mid-staging!) and issue ZERO reverse setSessionModel calls!
  const routeC = {
    model: "model-c",
    provider: "google",
    source: "session_pick" as const,
    revision: 4,
    token: "rt1:44444444444444444444444444444444",
    pending: null,
    conflict: null,
  };
  let driftedOnRetry = false;
  gateway.attachFile.mockImplementation(async () => {
    if (!driftedOnRetry) {
      driftedOnRetry = true;
      store.set(recordSessionRouteAtom, {
        profile: "default",
        sessionIds: ["new-session"],
        route: routeC,
        fromWireRouteView: true,
        origin: "ws_event",
      });
    }
    return { attached: true, path: "/tmp/doc.md", name: "doc.md", display_name: "doc.md", size: 8 };
  });

  await act(async () => {
    notices[0]!.resend();
  });
  await waitFor(() => expect(gateway.sendPrompt).toHaveBeenCalledTimes(2));
  expect(gateway.setSessionModel).toHaveBeenCalledTimes(1);
  // MUST send routeOther's token (frozen at retry click time), NOT routeC!
  expect(gateway.sendPrompt).toHaveBeenNthCalledWith(
    2,
    "new-session",
    expect.stringContaining("带附件首条"),
    expect.objectContaining({ expectedRoute: routeOther.token }),
  );
});

it("Home 草稿活跃 A + 排队 pending B（P0-4）：按 effectiveRouteTargetOf 校验并拦截，不静默发送 B", async () => {
  const activeAWithPendingB = {
    ...routeDefault,
    pending: {
      model: "model-b",
      provider: "anthropic",
      token: "rt1:99999999999999999999999999999999",
      state: "queued" as const,
    },
  };
  gateway.createSession.mockImplementationOnce(async () => {
    store.set(recordSessionRouteAtom, {
      profile: "default",
      sessionIds: ["new-session"],
      route: activeAWithPendingB,
      fromWireRouteView: true,
      origin: "rpc_create",
    });
    return "new-session";
  });

  const { result } = renderHook(() => useCreateAndSendSession(), { wrapper });
  await act(async () => {
    await result.current(
      { text: "应当拦截 pending B", attachments: [] },
      { updateAttachment: vi.fn() },
      { defaultModel: { model: "default-m", provider: "openai" } },
    );
  });

  expect(gateway.sendPrompt).not.toHaveBeenCalled();
  expect(readRouteMismatch(store.get(routeMismatchByKeyAtom), "default", ["new-session"])).toMatchObject({
    expectedModel: "default-m",
    actualRoute: activeAWithPendingB,
  });
});

it("普通非默认模型不弹确认，完成单次切模型并带冻结 token 发送", async () => {
  gateway.setSessionModel.mockResolvedValue({ route: routePro });
  const { result } = renderHook(() => useCreateAndSendSession(), { wrapper });
  await act(async () => {
    await result.current(payload, { updateAttachment: vi.fn() });
  });
  expect(confirm).not.toHaveBeenCalled();
  expect(gateway.setSessionModel).toHaveBeenCalledTimes(1);
  expect(gateway.sendPrompt).toHaveBeenCalledWith(
    "new-session",
    "保留这条草稿",
    expect.objectContaining({ expectedRoute: routePro.token }),
  );
  expect(gateway.closeSession).not.toHaveBeenCalled();
});

it("leaving Home during model resolution neither adopts the late session nor submits its draft", async () => {
  let resolve!: (result: { route: typeof routePro }) => void;
  gateway.setSessionModel.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  const onBeforeOpen = vi.fn();
  const { result } = renderHook(() => useCreateAndSendSession(), { wrapper });
  let current = true;
  const sending = result.current(payload, { updateAttachment: vi.fn() }, { onBeforeOpen, isCurrent: () => current });
  await waitFor(() => expect(gateway.setSessionModel).toHaveBeenCalledOnce());
  expect(gateway.createSession).toHaveBeenCalledWith(expect.objectContaining({ activate: false }));
  current = false;
  resolve({ route: routePro });
  await expect(sending).rejects.toBeInstanceOf(ModelSelectionCancelled);
  expect(onBeforeOpen).not.toHaveBeenCalled();
  expect(gateway.adoptCreatedSession).not.toHaveBeenCalled();
  expect(gateway.closeSession).toHaveBeenCalledWith("new-session", "default");
  expect(gateway.sendPrompt).not.toHaveBeenCalled();
});

it("closes an unopened session under its owner on non-cancellation errors", async () => {
  gateway.beginPrompt.mockImplementationOnce(() => { throw new Error("prepare failed"); });
  const { result } = renderHook(() => useCreateAndSendSession(), { wrapper });
  await expect(result.current({ text: "hello", attachments: [] }, { updateAttachment: vi.fn() }, {
    profile: "reviewer",
  })).rejects.toThrow("prepare failed");
  expect(gateway.closeSession).toHaveBeenCalledExactlyOnceWith("new-session", "reviewer");
  expect(gateway.sendPrompt).not.toHaveBeenCalled();
});

it("uses the first prompt as an optimistic title without claiming a user rename", async () => {
  const { result } = renderHook(() => useCreateAndSendSession(), { wrapper });
  const onBeforeOpen = vi.fn();
  await act(async () => {
    await result.current({ text: "请写一个例子", attachments: [] }, { updateAttachment: vi.fn() }, { onBeforeOpen });
  });
  expect(onBeforeOpen).toHaveBeenCalledWith("new-session", { title: "请写一个例子" });
  expect(gateway.sendPrompt).toHaveBeenCalledOnce();
  expect(gateway.setSessionTitle).not.toHaveBeenCalled();
});

it("H236：Home 默认模型裸自定义名 strata 与网关 custom:strata 等价，直接发送不弹 RouteMismatchBanner", async () => {
  const routeCustomStrata = {
    model: "qwen",
    provider: "custom:strata",
    source: "profile_default" as const,
    revision: 1,
    token: "rt1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    pending: null,
    conflict: null,
  };
  gateway.createSession.mockImplementationOnce(async () => {
    store.set(recordSessionRouteAtom, {
      profile: "default",
      sessionIds: ["new-session"],
      route: routeCustomStrata,
      fromWireRouteView: true,
      origin: "rpc_create",
    });
    return "new-session";
  });
  const { result } = renderHook(() => useCreateAndSendSession(), { wrapper });
  await act(async () => {
    await result.current(
      { text: "你好", attachments: [] },
      { updateAttachment: vi.fn() },
      { defaultModel: { model: "qwen", provider: "strata" } },
    );
  });

  expect(gateway.setSessionModel).not.toHaveBeenCalled();
  expect(readRouteMismatch(store.get(routeMismatchByKeyAtom), "default", ["new-session"])).toBeNull();
  expect(gateway.sendPrompt).toHaveBeenCalledWith(
    "new-session",
    "你好",
    expect.objectContaining({ expectedRoute: routeCustomStrata.token }),
  );
});

it("H236：显式选择裸自定义名 strata 且 session.create 已在 custom:strata 时，不重复调用 setSessionModel", async () => {
  const routeCustomStrata = {
    model: "qwen",
    provider: "custom:strata",
    source: "profile_default" as const,
    revision: 1,
    token: "rt1:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    pending: null,
    conflict: null,
  };
  gateway.createSession.mockImplementationOnce(async () => {
    store.set(recordSessionRouteAtom, {
      profile: "default",
      sessionIds: ["new-session"],
      route: routeCustomStrata,
      fromWireRouteView: true,
      origin: "rpc_create",
    });
    return "new-session";
  });
  const { result } = renderHook(() => useCreateAndSendSession(), { wrapper });
  await act(async () => {
    await result.current(
      { text: "直接发送", attachments: [], modelSelection: { model: "qwen", provider: "strata" } },
      { updateAttachment: vi.fn() },
    );
  });

  expect(gateway.setSessionModel).not.toHaveBeenCalled();
  expect(readRouteMismatch(store.get(routeMismatchByKeyAtom), "default", ["new-session"])).toBeNull();
  expect(gateway.sendPrompt).toHaveBeenCalledWith(
    "new-session",
    "直接发送",
    expect.objectContaining({ expectedRoute: routeCustomStrata.token }),
  );
});

it.each([
  ["stepfun", "custom:stepfun"],
  ["deepseek", "custom:deepseek"],
  ["openai", "custom:openai"],
  ["custom:strata", "custom:other"],
  ["custom", "custom:strata"],
] as const)("H236 安全边界：%s 与 %s 仍判定为不一致并拦截发送", async (expectedProvider, actualProvider) => {
  const mismatchedRoute = {
    model: "qwen",
    provider: actualProvider,
    source: "profile_default" as const,
    revision: 1,
    token: "rt1:cccccccccccccccccccccccccccccccc",
    pending: null,
    conflict: null,
  };
  gateway.createSession.mockImplementationOnce(async () => {
    store.set(recordSessionRouteAtom, {
      profile: "default",
      sessionIds: ["new-session"],
      route: mismatchedRoute,
      fromWireRouteView: true,
      origin: "rpc_create",
    });
    return "new-session";
  });
  const { result } = renderHook(() => useCreateAndSendSession(), { wrapper });
  await act(async () => {
    await result.current(
      { text: "应当拦截", attachments: [] },
      { updateAttachment: vi.fn() },
      { defaultModel: { model: "qwen", provider: expectedProvider } },
    );
  });

  expect(gateway.sendPrompt).not.toHaveBeenCalled();
  expect(readRouteMismatch(store.get(routeMismatchByKeyAtom), "default", ["new-session"])).toMatchObject({
    expectedModel: "qwen",
    expectedProvider,
    actualRoute: mismatchedRoute,
    draft: { text: "应当拦截" },
  });
});
