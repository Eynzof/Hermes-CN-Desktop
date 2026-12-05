import { describe, expect, it } from "vitest";
import { explainError } from "./errors";

describe("explainError", () => {
  it("names common provider errors in Chinese and keeps the raw text", () => {
    const raw = "Error code: 429 - {'error': {'message': 'Rate limit reached for requests', 'type': 'rate_limit_error'}}";
    expect(explainError(raw)).toEqual({ reason: "模型服务限流（429）", code: 429, raw });
    expect(explainError("Error code: 401 - Incorrect API key provided").reason).toBe("鉴权失败（401），检查 API Key");
    expect(explainError("This model's maximum context length is 128000 tokens").reason).toBe("上下文超出模型上限");
    expect(explainError("Request timed out after 600s").reason).toBe("请求超时");
    expect(explainError("connect ECONNREFUSED 127.0.0.1:8642").reason).toBe("网络连接失败");
    expect(explainError("HTTP 503 Service Unavailable").reason).toBe("模型服务暂时不可用（503）");
    expect(explainError("Error code: 402 - insufficient balance").reason).toBe("余额或额度不足（402）");
  });

  it("uses a short Chinese message as the reason itself", () => {
    expect(explainError("部署命令失败：缺少部署凭据")).toEqual({ reason: "部署命令失败：缺少部署凭据" });
  });

  it("falls back to a generic reason with the raw text folded", () => {
    expect(explainError("Traceback (most recent call last): KeyError: 'choices'")).toEqual({
      reason: "出错了",
      raw: "Traceback (most recent call last): KeyError: 'choices'",
    });
    expect(explainError(undefined)).toEqual({ reason: "出错了" });
    expect(explainError("   ")).toEqual({ reason: "出错了" });
  });
});
