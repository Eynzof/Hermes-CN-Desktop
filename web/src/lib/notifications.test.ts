import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayEvent, HermesUIMessage } from "@hermes/protocol";
import type { ChatSessionRuntime } from "@/stores/chat";
import type { NotificationSettings } from "@/stores/ui";

async function loadNotifications(seed: Record<string, unknown> = {}) {
  vi.resetModules();
  const uiStore = await import("@/lib/ui-store");
  uiStore.__resetUiStoreForTests(seed);
  const queryClientModule = await import("@/lib/query-client");
  const mod = await import("./notifications");
  return { ...mod, uiStore, queryClient: queryClientModule.queryClient };
}

function settings(overrides: Partial<NotificationSettings> = {}): NotificationSettings {
  return {
    system: true,
    sound: true,
    onComplete: true,
    onApproval: true,
    onCron: true,
    onlyBackground: true,
    ...overrides,
  };
}

function runtimeWith(partial: Partial<ChatSessionRuntime> = {}): ChatSessionRuntime {
  return {
    messages: [],
    streamStatus: "streaming",
    pendingApprovals: [],
    statusMessage: "",
    updatedAt: 0,
    ...partial,
  };
}

function userMessage(text: string): HermesUIMessage {
  return {
    id: "u1",
    sessionId: "s1",
    role: "user",
    createdAt: 0,
    status: "complete",
    parts: [{ type: "text", text }],
  } as HermesUIMessage;
}

function approvalEvent(
  payload: Record<string, unknown> | undefined = { request_id: "r1", command: "rm -rf build" },
  sessionId: string | undefined = "s1",
): GatewayEvent {
  return { type: "approval.request", session_id: sessionId, payload } as GatewayEvent;
}

function completeEvent(
  payload: Record<string, unknown> = {},
  sessionId: string | undefined = "s1",
): GatewayEvent {
  return { type: "message.complete", session_id: sessionId, payload } as GatewayEvent;
}

const never = () => false;

async function flushAsync(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
  delete (globalThis as any).window;
  vi.unstubAllGlobals();
});

describe("decideNotification — approval.request", () => {
  it("produces an approval action with command body and a stable dedupe key", async () => {
    const { decideNotification } = await loadNotifications();
    const action = decideNotification({
      event: approvalEvent(),
      prevRuntime: runtimeWith(),
      settings: settings(),
      alreadyNotified: never,
    });
    expect(action).toEqual({
      dedupeKey: "approval:s1:r1",
      kind: "approval",
      title: "需要你确认",
      body: "rm -rf build",
    });
  });

  it("falls back from command to reason to description to a default body", async () => {
    const { decideNotification } = await loadNotifications();
    const byReason = decideNotification({
      event: approvalEvent({ request_id: "r1", reason: "需要写入磁盘" }),
      prevRuntime: runtimeWith(),
      settings: settings(),
      alreadyNotified: never,
    });
    expect(byReason?.body).toBe("需要写入磁盘");

    const byDefault = decideNotification({
      event: approvalEvent({ request_id: "r1" }),
      prevRuntime: runtimeWith(),
      settings: settings(),
      alreadyNotified: never,
    });
    expect(byDefault?.body).toBe("Hermes 在等你确认，确认后才能继续");
  });

  it("returns null when the approval toggle is off", async () => {
    const { decideNotification } = await loadNotifications();
    expect(
      decideNotification({
        event: approvalEvent(),
        prevRuntime: runtimeWith(),
        settings: settings({ onApproval: false }),
        alreadyNotified: never,
      }),
    ).toBeNull();
  });

  it("returns null when both system notification and sound are off", async () => {
    const { decideNotification } = await loadNotifications();
    expect(
      decideNotification({
        event: approvalEvent(),
        prevRuntime: runtimeWith(),
        settings: settings({ system: false, sound: false }),
        alreadyNotified: never,
      }),
    ).toBeNull();
  });

  it("returns null without a request_id (cannot dedupe replays)", async () => {
    const { decideNotification } = await loadNotifications();
    expect(
      decideNotification({
        event: approvalEvent({ command: "rm -rf build" }),
        prevRuntime: runtimeWith(),
        settings: settings(),
        alreadyNotified: never,
      }),
    ).toBeNull();
  });

  it("returns null when the approval is already pending in the previous runtime", async () => {
    const { decideNotification } = await loadNotifications();
    expect(
      decideNotification({
        event: approvalEvent(),
        prevRuntime: runtimeWith({
          pendingApprovals: [{ requestId: "r1", sessionId: "s1", command: "rm -rf build" }],
        }),
        settings: settings(),
        alreadyNotified: never,
      }),
    ).toBeNull();
  });

  it("returns null when the dedupe key was already notified", async () => {
    const { decideNotification } = await loadNotifications();
    expect(
      decideNotification({
        event: approvalEvent(),
        prevRuntime: runtimeWith(),
        settings: settings(),
        alreadyNotified: (key) => key === "approval:s1:r1",
      }),
    ).toBeNull();
  });

  it("truncates an overlong command body", async () => {
    const { decideNotification } = await loadNotifications();
    const action = decideNotification({
      event: approvalEvent({ request_id: "r1", command: "x".repeat(500) }),
      prevRuntime: runtimeWith(),
      settings: settings(),
      alreadyNotified: never,
    });
    expect(action?.body.length).toBeLessThanOrEqual(120);
    expect(action?.body.endsWith("…")).toBe(true);
  });

  it("does not split surrogate pairs when truncating", async () => {
    const { decideNotification } = await loadNotifications();
    const action = decideNotification({
      event: approvalEvent({ request_id: "r1", command: "🚀".repeat(200) }),
      prevRuntime: runtimeWith(),
      settings: settings(),
      alreadyNotified: never,
    });
    const body = action?.body ?? "";
    expect(body.endsWith("…")).toBe(true);
    expect(Array.from(body).length).toBeLessThanOrEqual(120);
    // 截断点不能落在代理对中间产生孤立代理字符。
    expect(body).toMatch(/^(?:🚀)+…$/u);
  });
});

describe("decideNotification — message.complete", () => {
  it("produces a complete action summarizing the latest user prompt", async () => {
    const { decideNotification } = await loadNotifications();
    const action = decideNotification({
      event: completeEvent({ status: "complete" }),
      prevRuntime: runtimeWith({
        activeAssistantId: "live-assistant-1",
        messages: [userMessage("帮我重构登录模块")],
      }),
      settings: settings(),
      alreadyNotified: never,
    });
    expect(action).toEqual({
      dedupeKey: "complete:s1:live-assistant-1",
      kind: "complete",
      title: "回复完成",
      body: "帮我重构登录模块",
    });
  });

  it("falls back to a default body without a user prompt", async () => {
    const { decideNotification } = await loadNotifications();
    const action = decideNotification({
      event: completeEvent(),
      prevRuntime: runtimeWith({ activeAssistantId: "live-assistant-1" }),
      settings: settings(),
      alreadyNotified: never,
    });
    expect(action?.body).toBe("Hermes 已经回复");
  });

  it("maps status=error to an error action carrying the error text", async () => {
    const { decideNotification } = await loadNotifications();
    const action = decideNotification({
      event: completeEvent({ status: "error", error: "API Key 已失效" }),
      prevRuntime: runtimeWith({ activeAssistantId: "live-assistant-1" }),
      settings: settings(),
      alreadyNotified: never,
    });
    expect(action?.kind).toBe("error");
    expect(action?.title).toBe("回复出错");
    expect(action?.body).toBe("API Key 已失效");
  });

  it("returns null without an active assistant turn (SSE replay protection)", async () => {
    const { decideNotification } = await loadNotifications();
    expect(
      decideNotification({
        event: completeEvent(),
        prevRuntime: runtimeWith(),
        settings: settings(),
        alreadyNotified: never,
      }),
    ).toBeNull();
    expect(
      decideNotification({
        event: completeEvent(),
        prevRuntime: undefined,
        settings: settings(),
        alreadyNotified: never,
      }),
    ).toBeNull();
  });

  it("returns null after a manual interrupt", async () => {
    const { decideNotification } = await loadNotifications();
    expect(
      decideNotification({
        event: completeEvent(),
        prevRuntime: runtimeWith({ activeAssistantId: "live-assistant-1", interrupted: true }),
        settings: settings(),
        alreadyNotified: never,
      }),
    ).toBeNull();
  });

  it("returns null when the complete toggle is off", async () => {
    const { decideNotification } = await loadNotifications();
    expect(
      decideNotification({
        event: completeEvent(),
        prevRuntime: runtimeWith({ activeAssistantId: "live-assistant-1" }),
        settings: settings({ onComplete: false }),
        alreadyNotified: never,
      }),
    ).toBeNull();
  });
});

describe("decideNotification — other events", () => {
  it("ignores unrelated event types and missing session ids", async () => {
    const { decideNotification } = await loadNotifications();
    expect(
      decideNotification({
        event: { type: "tool.start", session_id: "s1", payload: {} } as GatewayEvent,
        prevRuntime: runtimeWith({ activeAssistantId: "a" }),
        settings: settings(),
        alreadyNotified: never,
      }),
    ).toBeNull();
    expect(
      decideNotification({
        event: {
          type: "approval.request",
          payload: { request_id: "r1", command: "rm -rf build" },
        } as GatewayEvent,
        prevRuntime: runtimeWith(),
        settings: settings(),
        alreadyNotified: never,
      }),
    ).toBeNull();
  });
});

describe("dedupe store", () => {
  it("remembers marked keys", async () => {
    const { markNotified, hasNotified } = await loadNotifications();
    expect(hasNotified("k1")).toBe(false);
    markNotified("k1");
    markNotified("k1");
    expect(hasNotified("k1")).toBe(true);
  });

  it("evicts the oldest keys beyond the FIFO cap of 500", async () => {
    const { markNotified, hasNotified } = await loadNotifications();
    for (let i = 0; i < 501; i += 1) markNotified(`k${i}`);
    expect(hasNotified("k0")).toBe(false);
    expect(hasNotified("k1")).toBe(true);
    expect(hasNotified("k500")).toBe(true);
  });
});

describe("shouldPlayFallbackSound", () => {
  const delivered = { delivered: true, focused: false };
  const undelivered = { delivered: false, focused: false };

  it("never plays when the sound toggle is off", async () => {
    const { shouldPlayFallbackSound } = await loadNotifications();
    expect(shouldPlayFallbackSound(settings({ sound: false }), undelivered)).toBe(false);
    expect(shouldPlayFallbackSound(settings({ sound: false, system: false }), undelivered)).toBe(false);
  });

  it("stays silent in the foreground when only-background is on", async () => {
    const { shouldPlayFallbackSound } = await loadNotifications();
    expect(
      shouldPlayFallbackSound(settings(), { delivered: false, focused: true }),
    ).toBe(false);
    expect(
      shouldPlayFallbackSound(settings({ onlyBackground: false }), {
        delivered: false,
        focused: true,
      }),
    ).toBe(true);
  });

  it("skips the chime when the system notification carried its own sound", async () => {
    const { shouldPlayFallbackSound } = await loadNotifications();
    expect(shouldPlayFallbackSound(settings(), delivered)).toBe(false);
  });

  it("stays silent when Rust already sent this turn's notice from the tray (F-19)", async () => {
    const { shouldPlayFallbackSound } = await loadNotifications();
    expect(shouldPlayFallbackSound(settings(), { ...undelivered, duplicate: true })).toBe(false);
    expect(
      shouldPlayFallbackSound(settings({ system: false }), { ...undelivered, duplicate: true }),
    ).toBe(false);
  });

  it("plays when system notifications are disabled or failed", async () => {
    const { shouldPlayFallbackSound } = await loadNotifications();
    expect(shouldPlayFallbackSound(settings({ system: false }), undelivered)).toBe(true);
    expect(
      shouldPlayFallbackSound(settings(), { ...undelivered, error: "permission denied" }),
    ).toBe(true);
  });
});

describe("notifyFromGatewayEvent", () => {
  class FakeAudioContext {
    static created = 0;
    state = "running";
    currentTime = 0;
    destination = {};
    constructor() {
      FakeAudioContext.created += 1;
    }
    createGain() {
      return {
        gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
        connect: vi.fn(),
      };
    }
    createOscillator() {
      return {
        type: "sine",
        frequency: { setValueAtTime: vi.fn() },
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
    }
    resume() {
      return Promise.resolve();
    }
  }

  beforeEach(() => {
    FakeAudioContext.created = 0;
    vi.stubGlobal("AudioContext", FakeAudioContext);
  });

  it("is a no-op without the desktop bridge", async () => {
    const { notifyFromGatewayEvent } = await loadNotifications();
    (globalThis as any).window = {};
    expect(() => notifyFromGatewayEvent(approvalEvent(), runtimeWith())).not.toThrow();
  });

  it("invokes desktopNotify once with the settings-driven payload", async () => {
    const { notifyFromGatewayEvent } = await loadNotifications();
    const desktopNotify = vi
      .fn()
      .mockResolvedValue({ delivered: true, focused: false, attentionRequested: true });
    (globalThis as any).window = { hermesDesktop: { desktopNotify } };

    notifyFromGatewayEvent(approvalEvent(), runtimeWith());
    await flushAsync();

    expect(desktopNotify).toHaveBeenCalledTimes(1);
    expect(desktopNotify).toHaveBeenCalledWith({
      kind: "approval",
      title: "需要你确认",
      body: "rm -rf build",
      showSystemNotification: true,
      withSound: true,
      respectFocus: true,
      requestAttention: true,
      sessionId: "s1",
    });
  });

  it("tags turn notices with the gateway session id so Rust can dedupe (F-19)", async () => {
    const { notifyFromGatewayEvent } = await loadNotifications();
    const desktopNotify = vi
      .fn()
      .mockResolvedValue({ delivered: false, focused: false, attentionRequested: false, duplicate: true });
    (globalThis as any).window = { hermesDesktop: { desktopNotify } };

    notifyFromGatewayEvent(
      completeEvent({}, "gw-1"),
      runtimeWith({ activeAssistantId: "a1", messages: [userMessage("只回复 OK")] }),
    );
    await flushAsync();

    expect(desktopNotify).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "complete", gatewaySessionId: "gw-1" }),
    );
    // Rust 已经发过：页面不补提示音。
    expect(FakeAudioContext.created).toBe(0);
  });

  it("does not notify twice for a replayed event", async () => {
    const { notifyFromGatewayEvent } = await loadNotifications();
    const desktopNotify = vi
      .fn()
      .mockResolvedValue({ delivered: true, focused: false, attentionRequested: false });
    (globalThis as any).window = { hermesDesktop: { desktopNotify } };

    notifyFromGatewayEvent(approvalEvent(), runtimeWith());
    notifyFromGatewayEvent(approvalEvent(), runtimeWith());
    await flushAsync();

    expect(desktopNotify).toHaveBeenCalledTimes(1);
  });

  it("swallows bridge rejections", async () => {
    const { notifyFromGatewayEvent } = await loadNotifications();
    const desktopNotify = vi.fn().mockRejectedValue(new Error("ipc down"));
    (globalThis as any).window = { hermesDesktop: { desktopNotify } };

    expect(() => notifyFromGatewayEvent(approvalEvent(), runtimeWith())).not.toThrow();
    await flushAsync();
    expect(desktopNotify).toHaveBeenCalledTimes(1);
  });

  it("plays the WebAudio chime when system notifications are disabled", async () => {
    const { notifyFromGatewayEvent } = await loadNotifications({
      "hermes.notify-system": false,
    });
    const desktopNotify = vi
      .fn()
      .mockResolvedValue({ delivered: false, focused: false, attentionRequested: true });
    (globalThis as any).window = { hermesDesktop: { desktopNotify } };

    notifyFromGatewayEvent(approvalEvent(), runtimeWith());
    await flushAsync();

    expect(desktopNotify).toHaveBeenCalledWith(
      expect.objectContaining({ showSystemNotification: false, withSound: true }),
    );
    expect(FakeAudioContext.created).toBe(1);
  });

  it("respects disabled event-type toggles end to end", async () => {
    const { notifyFromGatewayEvent } = await loadNotifications({
      "hermes.notify-on-approval": false,
    });
    const desktopNotify = vi.fn();
    (globalThis as any).window = { hermesDesktop: { desktopNotify } };

    notifyFromGatewayEvent(approvalEvent(), runtimeWith());
    await flushAsync();

    expect(desktopNotify).not.toHaveBeenCalled();
  });

  it("prefixes the body with the session title from the query cache", async () => {
    const { notifyFromGatewayEvent, queryClient } = await loadNotifications();
    queryClient.setQueryData(["sessions", "default", 50, 0], {
      sessions: [{ id: "s1", title: "重构登录" }],
      total: 1,
      limit: 50,
      offset: 0,
    });
    const desktopNotify = vi
      .fn()
      .mockResolvedValue({ delivered: true, focused: false, attentionRequested: false });
    (globalThis as any).window = { hermesDesktop: { desktopNotify } };

    notifyFromGatewayEvent(approvalEvent(), runtimeWith());
    await flushAsync();

    expect(desktopNotify).toHaveBeenCalledWith(
      expect.objectContaining({ body: "「重构登录」 · rm -rf build" }),
    );
  });
});

describe("H248 — grapheme-safe truncation, Markdown stripping & localized errors", () => {
  it("never splits flag emojis, skin-tone modifiers, or ZWJ sequences on truncation", async () => {
    const { truncateGraphemes } = await loadNotifications();

    // Flag emoji 🇨🇳 is 2 code points: at 118 + 2 + 1 = 121 points (max 120, budget 119),
    // the whole flag must be dropped rather than leaving a lone regional indicator 🇨.
    const flagCut = truncateGraphemes(`${"a".repeat(118)}🇨🇳z`, 120);
    expect(flagCut).toBe(`${"a".repeat(118)}…`);
    expect(flagCut.includes("🇨")).toBe(false);

    // When the whole flag fits within budget (117 + 2 = 119 <= 119), keep it intact.
    const flagFit = truncateGraphemes(`${"a".repeat(117)}🇨🇳zz`, 120);
    expect(flagFit).toBe(`${"a".repeat(117)}🇨🇳…`);

    // Skin-tone modifier 👋🏽 (2 code points) must never lose its tone modifier.
    const skinCut = truncateGraphemes(`${"b".repeat(118)}👋🏽z`, 120);
    expect(skinCut).toBe(`${"b".repeat(118)}…`);
    expect(skinCut.includes("👋")).toBe(false);

    // ZWJ family 👨‍👩‍👧‍👦 (7 code points) must stay whole across repeated clusters.
    const zwjTruncated = truncateGraphemes("👨‍👩‍👧‍👦".repeat(30), 120);
    expect(zwjTruncated.endsWith("…")).toBe(true);
    expect(Array.from(zwjTruncated).length).toBeLessThanOrEqual(120);
    expect(zwjTruncated).toMatch(/^(?:👨‍👩‍👧‍👦)+…$/u);
  });

  it("strips Markdown formatting while protecting inline backtick code spans", async () => {
    const { stripMarkdown, decideNotification } = await loadNotifications();

    const plain = stripMarkdown(
      "### 检查 **认证模块** 中的 `foo_bar` 与 `a**b` 和 [接口文档](https://example.com/docs)",
    );
    expect(plain).toBe("检查 认证模块 中的 foo_bar 与 a**b 和 接口文档");

    const action = decideNotification({
      event: completeEvent({ status: "complete" }),
      prevRuntime: runtimeWith({
        activeAssistantId: "live-assistant-2",
        messages: [userMessage("修复 **登录** 里的 `token_refresh` 和 _超时_ 问题")],
      }),
      settings: settings(),
      alreadyNotified: never,
    });
    expect(action?.body).toBe("修复 登录 里的 token_refresh 和 超时 问题");
  });

  it("localizes raw English backend errors to Chinese and drops stack-trace paragraphs", async () => {
    const { localizeNotificationError, decideNotification } = await loadNotifications();

    expect(localizeNotificationError("401 Unauthorized: invalid_api_key")).toBe(
      "模型服务拒绝了 API Key",
    );
    expect(localizeNotificationError("HTTP 429 Too Many Requests: rate limit exceeded")).toBe(
      "请求太频繁，被模型服务限流了",
    );
    expect(localizeNotificationError("maximum context length is 128000 tokens")).toBe(
      "对话超出了模型的上下文长度",
    );
    expect(localizeNotificationError("402 Payment Required: insufficient_balance")).toBe(
      "模型服务的余额或额度不足",
    );
    expect(localizeNotificationError("503 Service Unavailable: overloaded")).toBe(
      "模型服务暂时不可用",
    );
    expect(localizeNotificationError("404 model_not_found: gpt-99 does not exist")).toBe(
      "找不到这个模型",
    );
    expect(
      localizeNotificationError("Traceback (most recent call last):\n  File \"agent.py\", line 42"),
    ).toBe("这次回复没有完成，点击查看详情");

    // Multi-paragraph Chinese error keeps only the first human summary paragraph.
    expect(
      localizeNotificationError("模型返回了无效格式\n\nTraceback (most recent call last):\n  File \"x.py\""),
    ).toBe("模型返回了无效格式");

    // Chinese Windows paths inside Tracebacks and single-newline stack frames must never leak.
    expect(
      localizeNotificationError(
        "Traceback (most recent call last):\n  File \"C:\\Users\\张三\\agent.py\", line 42\nValueError: bad state",
      ),
    ).toBe("这次回复没有完成，点击查看详情");
    expect(
      localizeNotificationError(
        "Traceback (most recent call last):\n  File \"C:\\Users\\张三\\agent.py\", line 42\nRateLimitError: 429 Too Many Requests",
      ),
    ).toBe("请求太频繁，被模型服务限流了");
    expect(
      localizeNotificationError(
        "模型调用失败\nTraceback (most recent call last):\n  File \"C:\\Users\\张三\\agent.py\", line 1",
      ),
    ).toBe("模型调用失败");
    expect(
      localizeNotificationError("请求异常\n  at runTask (C:\\Users\\张三\\app.js:12:4)"),
    ).toBe("请求异常");
    expect(localizeNotificationError("连接已断开")).toBe("与内核的连接断开了");
    // Unmatched pure-English backend errors must fail closed to Chinese in OS notifications.
    expect(
      localizeNotificationError("Unexpected provider socket hangup in upstream pool"),
    ).toBe("这次回复没有完成，点击查看详情");
    expect(
      localizeNotificationError("AUTH_SESSION_EXPIRED: remote cookie expired"),
    ).toBe("远程登录状态已过期，请重新登录");

    const action = decideNotification({
      event: completeEvent({
        status: "error",
        error: "429 rate_limit_exceeded\n\nTraceback (most recent call last):\n  File \"a.py\"",
      }),
      prevRuntime: runtimeWith({ activeAssistantId: "live-assistant-3" }),
      settings: settings(),
      alreadyNotified: never,
    });
    expect(action?.kind).toBe("error");
    expect(action?.body).toBe("请求太频繁，被模型服务限流了");
  });
});

describe("H244 P0-2 — temporary DND & screen-share privacy redaction in OS desktopNotify", () => {
  it("suppresses OS notification and chime while temporary DND is active", async () => {
    const { notifyFromGatewayEvent } = await loadNotifications();
    const dnd = await import("./notification-dnd");
    dnd.__resetNotificationControlsForTests();
    dnd.setNotificationDndPreset("30m");

    const desktopNotify = vi
      .fn()
      .mockResolvedValue({ delivered: true, focused: false, attentionRequested: true });
    (globalThis as any).window = { hermesDesktop: { desktopNotify } };

    notifyFromGatewayEvent(approvalEvent({ request_id: "r-dnd", command: "rm -rf /secret" }), runtimeWith());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(desktopNotify).not.toHaveBeenCalled();

    dnd.clearNotificationDnd();
  });

  it("redacts title, session name, and command body when screen-share privacy mode is enabled", async () => {
    const { notifyFromGatewayEvent, queryClient } = await loadNotifications();
    const dnd = await import("./notification-dnd");
    dnd.__resetNotificationControlsForTests();
    dnd.setNotificationPrivacyMode(true);

    queryClient.setQueryData(["sessions", "default"], {
      sessions: [{ id: "s1", title: "机密薪资库核对" }],
      total: 1,
      limit: 50,
      offset: 0,
    });
    const desktopNotify = vi
      .fn()
      .mockResolvedValue({ delivered: true, focused: false, attentionRequested: true });
    (globalThis as any).window = { hermesDesktop: { desktopNotify } };

    notifyFromGatewayEvent(
      approvalEvent({ request_id: "r-priv", command: "psql -c 'DROP TABLE payroll'" }),
      runtimeWith(),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(desktopNotify).toHaveBeenCalledTimes(1);
    const payload = desktopNotify.mock.calls[0]?.[0];
    expect(payload.title).toBe("有待处理操作");
    expect(payload.body).not.toContain("机密薪资库核对");
    expect(payload.body).not.toContain("DROP TABLE payroll");

    dnd.setNotificationPrivacyMode(false);
  });
});
