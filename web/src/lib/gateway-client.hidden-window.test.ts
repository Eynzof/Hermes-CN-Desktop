// F-19 定位用的证据：窗口收进托盘后页面计时器被节流 / 时钟跳变时，GatewayClient 会怎样。
//
// 现场（1.0.3-qa.3，Enzo-Win）：收进托盘 120 秒后页面报 `RPC timeout: prompt.submit`，
// 内核整轮只有一条 ws 连接、没有断开或重连。曾怀疑是 JS 时钟跳变看门狗把连接拆掉重连；
// 下面两组用例说明：桌面端（Tauri 桥带 onSystemResume）根本没装看门狗，节流和跳变都不会
// 拆连接，没收到应答时唯一的结果就是现场那条 RPC timeout；而看门狗真的触发时，
// 报的是「WebSocket connection lost」并且会重连——和现场对不上。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GatewayClient } from "./gateway-client";

class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readyState = MockWebSocket.CONNECTING;
  sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onclose: ((ev?: { code?: number; reason?: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;

  constructor(public url: string) {
    MockWebSocket.instances.push(this);
  }

  open() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.();
    this.onmessage?.({ data: JSON.stringify({ method: "event", params: { type: "gateway.ready", payload: {} } }) });
  }

  send(data: string) {
    const frame = JSON.parse(data) as { id?: string; method?: string };
    if (frame.method === "runtime.describe" && frame.id) {
      this.onmessage?.({
        data: JSON.stringify({
          jsonrpc: "2.0",
          id: frame.id,
          error: { code: -32601, message: "Method not found" },
        }),
      });
      return;
    }
    if (frame.method !== "client.capabilities") this.sent.push(data);
  }

  close() {
    this.closed = true;
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.();
  }
}

function stubWindow(desktop?: Record<string, unknown>) {
  const listeners = new Map<string, () => void>();
  vi.stubGlobal("window", {
    location: { href: "http://localhost:9545/tasks/s1", protocol: "http:" },
    __HERMES_SESSION_TOKEN__: "token",
    addEventListener: (type: string, cb: () => void) => listeners.set(type, cb),
    removeEventListener: (type: string) => listeners.delete(type),
    ...(desktop ? { hermesDesktop: desktop } : {}),
  });
}

async function openClient() {
  const client = new GatewayClient();
  client.enableAutoReconnect();
  const connected = client.connect();
  MockWebSocket.instances[0]!.open();
  await connected;
  return client;
}

/** 窗口收在托盘里：定时器被节流，一分钟才醒一次，墙钟却照常走。 */
async function throttledMinute() {
  vi.setSystemTime(Date.now() + 58_000);
  await vi.advanceTimersByTimeAsync(2_000);
}

describe("GatewayClient 在窗口隐藏、计时器节流时（F-19）", () => {
  beforeEach(() => {
    MockWebSocket.instances = [];
    vi.stubGlobal("WebSocket", MockWebSocket);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("桌面端（Tauri 桥有 onSystemResume）不装时钟跳变看门狗：节流两分钟也不拆连接，没应答就是 RPC timeout", async () => {
    stubWindow({ onSystemResume: vi.fn(() => () => {}) });
    const client = await openClient();
    const ws = MockWebSocket.instances[0]!;

    const submit = client.request("prompt.submit", { session_id: "s1", text: "hi" });
    const outcome = submit.then(
      () => "resolved",
      (error: Error) => error.message,
    );
    // 应答帧一直没送到页面（窗口在托盘里）；其间计时器被节流、墙钟大步跳过。
    await throttledMinute();
    await throttledMinute();
    // 被节流的 120 秒 RPC 计时器终究会到点。
    await vi.advanceTimersByTimeAsync(120_000);

    expect(await outcome).toBe("RPC timeout: prompt.submit");
    // 整个过程只有一条连接，没有拆掉重连——与现场内核日志一致。
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(ws.closed).toBe(false);
    expect(client.state).toBe("open");
    client.close();
  });

  it("对照：没有原生唤醒信号（浏览器）时看门狗会触发，报的是 connection lost 并探测失败后重连，和现场不符", async () => {
    stubWindow();
    const client = await openClient();
    const submit = client.request("prompt.submit", { session_id: "s1", text: "hi" });
    const outcome = submit.then(
      () => "resolved",
      (error: Error) => error.message,
    );

    await throttledMinute();
    await vi.advanceTimersByTimeAsync(5_000);

    expect(await outcome).toBe("WebSocket connection lost");
    expect(MockWebSocket.instances[0]!.closed).toBe(true);
    expect(MockWebSocket.instances).toHaveLength(2);
    client.close();
  });

  it("桌面端：窗口切回前台（visible）时连接健康就不动它", async () => {
    stubWindow({ onSystemResume: vi.fn(() => () => {}) });
    const visibility = new Map<string, () => void>();
    vi.stubGlobal("document", {
      visibilityState: "visible",
      addEventListener: (type: string, cb: () => void) => visibility.set(type, cb),
      removeEventListener: (type: string) => visibility.delete(type),
    });
    const client = await openClient();
    visibility.get("visibilitychange")?.();
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(client.state).toBe("open");
    client.close();
  });
});
