import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyTurnError, errorNoticeSignature, presentError } from "./error-presentation";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("presentError", () => {
  it.each([
    ["Error code: 401 - invalid_api_key", "模型服务拒绝了 API Key", false],
    ["429 Too Many Requests", "请求太频繁，被模型服务限流了", true],
    ["Request timed out.", "模型响应超时", true],
    ["This model's maximum context length is 128000 tokens", "对话超出了模型的上下文长度", false],
    ["'claude-opus-5-5' is declared by multiple configured providers (custom:Micu, micu)", "这个模型在多个服务商下都有配置", false],
    ["503 Service Unavailable", "模型服务暂时不可用", true],
    ["连接已断开", "与内核的连接断开了", true],
    [
      "Model output entered a repetition loop and the stream was cut mid-loop; discarding the degenerate response.",
      "模型输出陷入重复循环，已自动停止",
      true,
    ],
    [
      "⚠️ **Response Stopped — Repetition Detected**\n\nThe model fell into a repetition loop.",
      "模型输出陷入重复循环，已自动停止",
      true,
    ],
    // 7 new P0-04 high-frequency rules:
    [
      "Your credit balance is too low to access the Anthropic API.",
      "模型服务的余额或额度不足",
      false,
    ],
    [
      "Error code: 400 - data_inspection_failed: Input data may contain inappropriate content.",
      "请求或回复触发了安全内容审查",
      false,
    ],
    [
      "Error code: 403 - unsupported_country_region_territory",
      "当前账号或所在地区无权访问该模型服务",
      false,
    ],
    [
      "SSL: CERTIFICATE_VERIFY_FAILED certificate verify failed: unable to get local issuer certificate",
      "网络代理或 SSL 证书校验失败",
      true,
    ],
    [
      "Error code: 400 - Conversation roles must alternate user/assistant/user/assistant",
      "请求格式不被当前模型接受",
      false,
    ],
    [
      "This model does not support images / vision input.",
      "当前模型不支持本次请求的能力",
      false,
    ],
    [
      "Provider closed the stream before emitting any text (stream_max_lifetime).",
      "模型返回为空或响应流提前中断",
      true,
    ],
    [
      "session busy: already running a turn",
      "当前会话正在处理上一条消息",
      true,
    ],
    [
      "launch_credentials_unavailable: No API key configured for provider",
      "尚未配置模型服务的访问凭证",
      false,
    ],
    [
      "Model 'qwen3.8-flash-next-abliterated-v2-iq4-xs' isn't available on custom.",
      "找不到这个模型",
      false,
    ],
    [
      "The model 'qwen3.8-flash-next-abliterated-v2-iq4-xs' is not loaded; currently serving 'huihui-qwen4-35b-a3b-abliterated-ud-q6_k_xl'",
      "找不到这个模型",
      false,
    ],
    [
      "Model 'gpt-5' isn't available on the free tier.",
      "模型服务的余额或额度不足",
      false,
    ],
  ])("translates %s", (raw, title, retryable) => {
    const shown = presentError(raw);
    expect(shown.title).toBe(title);
    expect(shown.retryable).toBe(retryable);
    expect(shown.detail).toBe(raw);
  });

  it("falls back to a generic message and keeps the original text", () => {
    expect(presentError("something odd")).toMatchObject({ title: "这次回复出错了", detail: "something odd", retryable: true });
  });

  it("points missing-credentials hint to the H177 配置 → 模型 menu path", () => {
    const shown = presentError("launch_credentials_unavailable: No API key configured for provider");
    expect(shown.hint).toContain("配置 → 模型");
    expect(shown.hint).not.toContain("设置 → 模型");
  });

  it("detects macOS desktop Errno 65 / No route to host and provides local network permission guidance and settings action", () => {
    vi.stubGlobal("navigator", { platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh)" });
    vi.stubGlobal("window", { __HERMES_RUNTIME__: { platform: "tauri" } });

    for (const raw of [
      "Connection error: [Errno 65] No route to host",
      "httpx.ConnectError: [Errno 65] No route to host",
      "connect EHOSTUNREACH 192.168.50.2:11434",
      "tcp connect error: No route to host (os error 65)",
      "Failed to connect to http://192.168.1.20:11434/v1: Operation not permitted",
    ]) {
      const shown = presentError(raw);
      expect(shown.hint).toContain("系统设置 → 隐私与安全性 → 本地网络");
      expect(shown.hint).toContain("Hermes Agent CN Desktop");
      expect(shown.hint).toContain("重启");
      expect(shown.retryable).toBe(true);
      expect((shown as { action?: { label: string; url: string } }).action).toEqual(
        expect.objectContaining({
          label: "打开本地网络设置",
          url: "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_LocalNetwork",
        }),
      );
    }
  });

  it("does not attach macOS local network settings action on Windows or Web mode", () => {
    vi.stubGlobal("navigator", { platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0)" });
    vi.stubGlobal("window", { __HERMES_RUNTIME__: { platform: "tauri" } });
    const winShown = presentError("Connection error: [Errno 65] No route to host");
    expect((winShown as { action?: unknown }).action).toBeUndefined();
    expect(winShown.title).toBe("连不上模型服务");

    vi.stubGlobal("navigator", { platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh)" });
    vi.stubGlobal("window", { __HERMES_RUNTIME__: { platform: "web" } });
    const webShown = presentError("Connection error: [Errno 65] No route to host");
    expect((webShown as { action?: unknown }).action).toBeUndefined();
  });

  it("provides zero-dead-end 1-click exits for all major non-retryable and retryable error families (H247 1.8)", () => {
    // 401 -> navigate /models + secondary /subscriptions
    expect(presentError("401 invalid_api_key")).toMatchObject({
      signature: "invalid_api_key",
      retryable: false,
      action: { kind: "navigate", to: "/models" },
      secondaryAction: { kind: "navigate", to: "/subscriptions" },
    });

    // 402 -> navigate /subscriptions + secondary /models
    expect(presentError("402 insufficient_quota")).toMatchObject({
      signature: "insufficient_balance",
      retryable: false,
      action: { kind: "navigate", to: "/subscriptions" },
      secondaryAction: { kind: "navigate", to: "/models" },
    });

    // Context length -> compress_session (/compress) primary + 新开对话 secondary (not blindly retryable)
    expect(presentError("maximum context length exceeded")).toMatchObject({
      signature: "context_length_exceeded",
      retryable: false,
      action: { kind: "compress_session", command: "/compress" },
      secondaryAction: { kind: "navigate", to: "/new" },
    });

    // 403 / region / SSL / timeout / network -> navigate /connection (never /advanced legacy alias)
    expect(presentError("403 unsupported_country_region_territory")).toMatchObject({
      signature: "forbidden_region",
      retryable: false,
      action: { kind: "navigate", to: "/connection" },
    });
    expect(presentError("SSL: CERTIFICATE_VERIFY_FAILED")).toMatchObject({
      signature: "ssl_cert_error",
      secondaryAction: { kind: "navigate", to: "/connection" },
    });
    expect(presentError("Request timed out.")).toMatchObject({
      signature: "request_timeout",
      secondaryAction: { kind: "navigate", to: "/connection" },
    });
    expect(presentError("ECONNREFUSED 127.0.0.1:8080")).toMatchObject({
      signature: "network_connection_failed",
      secondaryAction: { kind: "navigate", to: "/connection" },
    });

    // 429 rate limit -> retryable + secondary fallback chain config
    expect(presentError("429 Too Many Requests")).toMatchObject({
      signature: "rate_limit",
      retryable: true,
      secondaryAction: { kind: "navigate", to: "/models" },
    });

    // Generic fallback -> retryable + secondary /debug diagnostics
    const generic = presentError("unexpected provider hiccup");
    expect(generic.retryable).toBe(true);
    expect(generic.secondaryAction).toMatchObject({ kind: "navigate", to: "/debug" });

    // Consecutive errors of the same family share the exact same signature
    expect(errorNoticeSignature("429 Too Many Requests")).toBe(
      errorNoticeSignature("Rate limit exceeded on gpt-6.3-astra"),
    );
    expect(errorNoticeSignature("401 invalid_api_key")).not.toBe(
      errorNoticeSignature("429 Too Many Requests"),
    );
  });

  it("does not misclassify numeric prose like max 512 tokens or port 5000 as HTTP 5xx", () => {
    expect(presentError("Requested max 512 tokens but limit is lower").signature).not.toBe(
      "server_unavailable",
    );
    expect(presentError("Listener on port 5000 exited unexpectedly").signature).not.toBe(
      "server_unavailable",
    );
    expect(presentError("HTTP 502 Bad Gateway").signature).toBe("server_unavailable");
    expect(presentError("Error code: 503 - upstream overloaded").signature).toBe(
      "server_unavailable",
    );
  });

  it("matches Core zh.yaml localized turn failures without misrouting missing credentials to /connection", () => {
    // Core locales/zh.yaml:715 (`no_credentials`) includes "无法连接", which must NOT match network_connection_failed
    const zhNoCreds = presentError(
      "无法连接到 AI 模型 — 您的登录已过期或缺少 API 密钥。请使用 /login 重新登录，或检查您的 API 密钥。",
    );
    expect(zhNoCreds.signature).toBe("missing_credentials");
    expect(zhNoCreds.action).toMatchObject({ kind: "navigate", to: "/models" });

    // Core locales/zh.yaml:717 (`launch_credentials_unavailable`) has no English "Details:" suffix
    const zhLaunchCreds = presentError(
      "此会话无法再使用它开始时的 API 密钥。请重新配置您的凭据，然后开始新会话。",
    );
    expect(zhLaunchCreds.signature).toBe("missing_credentials");
    expect(zhLaunchCreds.action).toMatchObject({ kind: "navigate", to: "/models" });

    // Core locales/zh.yaml:692 (`context_overflow`) omits the word "上下文"
    const zhOverflow = presentError(
      "这段对话已经太长，我无法一次读完。请尝试新开一个对话，或使用 /compress 总结之前的消息。",
    );
    expect(zhOverflow.signature).toBe("context_length_exceeded");
    expect(zhOverflow.action).toMatchObject({ kind: "compress_session", command: "/compress" });

    // Structured failureReason dispatches directly ahead of text regexes
    const structured = classifyTurnError("opaque provider error", {
      failureReason: "no_credentials",
    });
    expect(structured.signature).toBe("missing_credentials");
    expect(structured.action).toMatchObject({ kind: "navigate", to: "/models" });
  });
});
