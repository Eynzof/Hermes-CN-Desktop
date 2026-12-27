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
