import { describe, expect, it } from "vitest";
import { presentError } from "./error-presentation";

describe("presentError", () => {
  it.each([
    ["Error code: 401 - invalid_api_key", "模型服务拒绝了 API Key", false],
    ["429 Too Many Requests", "请求太频繁，被模型服务限流了", true],
    ["Request timed out.", "模型响应超时", true],
    ["This model's maximum context length is 128000 tokens", "对话超出了模型的上下文长度", true],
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
  ])("translates %s", (raw, title, retryable) => {
    const shown = presentError(raw);
    expect(shown.title).toBe(title);
    expect(shown.retryable).toBe(retryable);
    expect(shown.detail).toBe(raw);
  });

  it("falls back to a generic message and keeps the original text", () => {
    expect(presentError("something odd")).toMatchObject({ title: "这次回复出错了", detail: "something odd", retryable: true });
  });
});
