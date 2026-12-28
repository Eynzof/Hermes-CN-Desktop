// @vitest-environment jsdom
// F-19：窗口收进托盘期间回合结束、页面没处理到结束事件；窗口重新显示后要把回复补出来。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDefaultStore } from "jotai";
import type { GatewayEvent, HermesUIMessage } from "@hermes/protocol";
import { applyGatewayEventAtom, chatRuntimeBySessionAtom, createEmptyChatRuntime, gwSessionIdAtom, type ChatSessionRuntime } from "@/stores/chat";
import { promptNoticesAtom, type SessionPromptNotice } from "@/stores/prompt-recovery";
import { rememberSessionMapping } from "@/lib/session-map";
import { queryClient } from "@/lib/query-client";

const client = vi.hoisted(() => ({
  state: "open",
  request: vi.fn(),
  forceReconnect: vi.fn(),
}));
vi.mock("@/lib/gateway-client", () => ({
  getGatewayClient: () => ({
    get state() {
      return client.state;
    },
    enableAutoReconnect: vi.fn(),
    disableAutoReconnect: vi.fn(),
    onState: () => () => {},
    onAny: () => () => {},
    on: () => () => {},
    request: client.request,
    forceReconnect: client.forceReconnect,
  }),
}));

import {
  activeSessionNeedsResync,
  resyncActiveSessionAfterHidden,
  settleTurnEndedWhileDetached,
} from "./use-gateway";

const gatewayId = "274ade01";
const persistentId = "20261219_205536_274ade";
const store = getDefaultStore();

function stuckRuntime(overrides: Partial<ChatSessionRuntime> = {}): ChatSessionRuntime {
  const user = {
    id: "live-user-1",
    sessionId: gatewayId,
    role: "user",
    createdAt: 1,
    status: "complete",
    parts: [{ type: "text", text: "只回复 OK" }],
  } as HermesUIMessage;
  const placeholder = {
    id: "live-assistant-1",
    sessionId: gatewayId,
    role: "assistant",
    createdAt: 2,
    status: "streaming",
    parts: [],
  } as unknown as HermesUIMessage;
  return {
    ...createEmptyChatRuntime(),
    messages: [user, placeholder],
    streamStatus: "streaming",
    statusMessage: "正在唤醒 Hermes…",
    activeAssistantId: "live-assistant-1",
    turnStartedAt: 1_000,
    updatedAt: 2_000,
    ...overrides,
  };
}

function runtime(): ChatSessionRuntime | undefined {
  return store.get(chatRuntimeBySessionAtom)[gatewayId];
}

beforeEach(() => {
  client.state = "open";
  client.request.mockReset();
  client.forceReconnect.mockReset();
  rememberSessionMapping(gatewayId, persistentId);
  store.set(chatRuntimeBySessionAtom, { [gatewayId]: stuckRuntime() });
  store.set(gwSessionIdAtom, gatewayId);
  store.set(promptNoticesAtom, {});
});

afterEach(() => {
  vi.restoreAllMocks();
  store.set(chatRuntimeBySessionAtom, {});
  store.set(promptNoticesAtom, {});
});

describe("activeSessionNeedsResync", () => {
  it("当前对话有回合在进行（含「连接断开，正在重新连接…」）时需要核对", () => {
    expect(activeSessionNeedsResync()).toBe(true);
    store.set(chatRuntimeBySessionAtom, { [gatewayId]: stuckRuntime({ streamStatus: "connecting" }) });
    expect(activeSessionNeedsResync()).toBe(true);
  });

  it("回合已经结束、或没有打开的对话：不核对", () => {
    store.set(chatRuntimeBySessionAtom, { [gatewayId]: stuckRuntime({ streamStatus: "complete" }) });
    expect(activeSessionNeedsResync()).toBe(false);
    store.set(gwSessionIdAtom, null);
    expect(activeSessionNeedsResync()).toBe(false);
  });

  it("消息停在「可能已发送」（120 秒 RPC 超时那种）也要核对；别的对话的不算", () => {
    store.set(chatRuntimeBySessionAtom, { [gatewayId]: stuckRuntime({ streamStatus: "idle" }) });
    const notice = (sessionId: string) => ({ sessionId, status: "uncertain" }) as unknown as SessionPromptNotice;
    store.set(promptNoticesAtom, { other: notice("another-session") });
    expect(activeSessionNeedsResync()).toBe(false);
    store.set(promptNoticesAtom, { mine: notice(gatewayId) });
    expect(activeSessionNeedsResync()).toBe(true);
  });
});

describe("resyncActiveSessionAfterHidden（窗口从托盘重新显示）", () => {
  it("连接还在、回合在收起期间已经结束：resume 后按历史收尾，不再停在「正在唤醒」", async () => {
    client.request.mockImplementation(async (method: string) =>
      method === "session.resume" ? { session_id: gatewayId, running: false } : {});
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");

    await resyncActiveSessionAfterHidden("main-window-shown");

    expect(client.request).toHaveBeenCalledWith(
      "session.resume",
      expect.objectContaining({ session_id: persistentId }),
      expect.anything(),
    );
    expect(client.forceReconnect).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(runtime()?.streamStatus).toBe("idle"));
    expect(runtime()?.messages).toEqual([]);
    expect(runtime()?.activeAssistantId).toBeUndefined();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["session-messages"] });
  });

  it("回合还在跑：重新接上，保留已显示的内容", async () => {
    client.request.mockImplementation(async (method: string) =>
      method === "session.resume" ? { session_id: gatewayId, running: true, turn_started_at: 0.5 } : {});

    await resyncActiveSessionAfterHidden("visible");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(runtime()?.streamStatus).toBe("streaming");
    expect(runtime()?.messages).toHaveLength(2);
  });

  it("连接已经断了：交给重连流程（连上后会自己 resume）", async () => {
    client.state = "closed";
    await resyncActiveSessionAfterHidden("main-window-shown");
    expect(client.forceReconnect).toHaveBeenCalledWith("resync:main-window-shown");
    expect(client.request).not.toHaveBeenCalled();
  });

  it("正在连：什么都不做", async () => {
    client.state = "connecting";
    await resyncActiveSessionAfterHidden("visible");
    expect(client.forceReconnect).not.toHaveBeenCalled();
    expect(client.request).not.toHaveBeenCalled();
  });
});

describe("settleTurnEndedWhileDetached", () => {
  it("只清还停在「进行中」的会话", async () => {
    store.set(chatRuntimeBySessionAtom, {
      [gatewayId]: stuckRuntime(),
      idle: { ...createEmptyChatRuntime(), messages: stuckRuntime().messages },
    });
    await settleTurnEndedWhileDetached([gatewayId, "idle", "missing"]);
    expect(runtime()?.messages).toEqual([]);
    expect(store.get(chatRuntimeBySessionAtom).idle?.messages).toHaveLength(2);
  });

  it.each([
    { ownerProfile: "other" }, { activeAssistantId: "next" }, { localPromptCount: 2 }, { turnStartedAt: 9_999 },
  ])("拉历史期间切换档案或开始新回合时跳过旧收尾 %o", async change => {
    vi.spyOn(queryClient, "invalidateQueries").mockImplementation(async () => {
      store.set(chatRuntimeBySessionAtom, { [gatewayId]: stuckRuntime(change) });
    });
    await settleTurnEndedWhileDetached([gatewayId]);
    expect(runtime()?.messages).toHaveLength(2);
    expect(runtime()?.streamStatus).toBe("streaming");
  });

  it("仅迟到帧推进事件游标时仍能结束离线回合并保留新游标", async () => {
    store.set(chatRuntimeBySessionAtom, { [gatewayId]: stuckRuntime({ lastEventSeq: 40, executionGeneration: 5 }) });
    vi.spyOn(queryClient, "invalidateQueries").mockImplementation(async () => {
      store.set(applyGatewayEventAtom, {
        type: "status.update", session_id: gatewayId, session_seq: 41, execution_generation: 4,
        payload: { kind: "provider_wait", text: "stale progress" },
      } as GatewayEvent);
    });
    await settleTurnEndedWhileDetached([gatewayId]);
    expect(runtime()).toMatchObject({ streamStatus: "idle", lastEventSeq: 41, messages: [], statusMessage: "" });
    expect(runtime()?.activeAssistantId).toBeUndefined();
  });

  it("离线终态仅丢弃运行中的临时行，保留档案、路由、授权和回放信息", async () => {
    const binding = {
      ownerProfile: "work", sessionYolo: true, executionGeneration: 5, authorityEpoch: 3,
      localPromptCount: 2, normalCompletionCount: 1, lastEventSeq: 41,
      route: { model: "test", provider: "example", source: "profile_default", revision: 2, token: "route" },
    } as const;
    store.set(chatRuntimeBySessionAtom, { [gatewayId]: stuckRuntime(binding) });
    await settleTurnEndedWhileDetached([gatewayId]);
    expect(runtime()).toMatchObject({ ...binding, streamStatus: "idle", messages: [], statusMessage: "" });
    expect(runtime()?.turnStartedAt).toBeUndefined();
    expect(runtime()?.activeAssistantId).toBeUndefined();
  });

  it("历史拉不到也照样收尾", async () => {
    vi.spyOn(queryClient, "invalidateQueries").mockRejectedValue(new Error("offline"));
    await settleTurnEndedWhileDetached([gatewayId]);
    expect(runtime()?.streamStatus).toBe("idle");
  });
});
