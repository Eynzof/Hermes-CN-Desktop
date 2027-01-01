import { beforeEach, describe, expect, it } from "vitest";
import { JsonRpcGatewayError } from "@hermes/gateway-client";
import { debugBus } from "./debug-bus";
import { GatewayRpcError } from "./gateway-client-types";
import {
  GatewayResultError,
  humanizeGatewayError,
  parseGatewayResult,
} from "./gateway-result";

const passSchema = { parse: (v: unknown) => v as { ok: boolean } };

function zodErrorDouble(): Error {
  const err = Object.assign(new Error('[{"path":["session_id"],"message":"Required"}]'), {
    issues: [{ path: ["session_id"], message: "Required" }],
  });
  err.name = "ZodError";
  return err;
}

// A schema double that throws a ZodError-shaped error, like the real
// `SessionResumeResult.parse` does when `session_id` is missing (#58).
const failSchema = {
  parse: (_v: unknown): { session_id: string } => {
    throw zodErrorDouble();
  },
};

describe("parseGatewayResult", () => {
  beforeEach(() => debugBus.clear());

  it("returns the parsed value on success", () => {
    expect(parseGatewayResult(passSchema, { ok: true }, "session.create")).toEqual({
      ok: true,
    });
  });

  it("throws a friendly GatewayResultError instead of the raw ZodError blob", () => {
    let thrown: unknown;
    try {
      parseGatewayResult(failSchema, { accepted: true, async: true }, "session.resume");
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(GatewayResultError);
    const err = thrown as GatewayResultError;
    expect(err.method).toBe("session.resume");
    // Method names stay in debugBus, not user-facing copy.
    expect(err.message).not.toContain("session.resume");
    expect(err.message).toContain("无法识别的响应");
    // The infamous raw Zod blob must not reach the user.
    expect(err.message).not.toContain("session_id");
    expect(err.message).not.toContain("Required");
  });

  it("records a redacted gateway debug entry on parse failure", () => {
    expect(() =>
      parseGatewayResult(failSchema, { accepted: true, async: true }, "session.resume"),
    ).toThrow(GatewayResultError);
    const entries = debugBus.snapshot();
    const last = entries[entries.length - 1];
    expect(last?.type).toBe("gateway");
    expect(last?.level).toBe("error");
    expect(last?.summary).toContain("session.resume");
  });
});

describe("humanizeGatewayError", () => {
  it("passes through an already-friendly GatewayResultError message", () => {
    expect(humanizeGatewayError(new GatewayResultError("自定义友好消息", "session.create"))).toBe(
      "自定义友好消息",
    );
  });

  it("converts a raw ZodError into a friendly message without leaking fields", () => {
    const msg = humanizeGatewayError(zodErrorDouble());
    expect(msg).not.toContain("session_id");
    expect(msg).toContain("无法识别");
  });

  it("localizes timeout errors", () => {
    const message = humanizeGatewayError(new Error("RPC timeout: session.resume"));
    expect(message).toContain("超时");
    expect(message).toContain("LM Studio");
    // The dev-facing jargon (64K context, OOM, 显存) is intentionally dropped.
    expect(message).not.toContain("OOM");
  });

  it("localizes connection-closed errors", () => {
    expect(humanizeGatewayError(new Error("WebSocket closed"))).toContain("连接已断开");
    expect(humanizeGatewayError(new Error("WebSocket connection lost"))).toContain("连接已断开");
  });

  it("fails closed to Chinese on unknown English errors and covers gateway/RPC codes", () => {
    expect(humanizeGatewayError(new Error("unknown method: foo"))).toBe(
      "操作未完成，请重试。",
    );
    expect(humanizeGatewayError(new Error("gateway not connected"))).toContain("尚未连接到内核");
    expect(humanizeGatewayError(new Error("AUTH_SESSION_EXPIRED: cookie stale"))).toContain(
      "远程登录状态已过期",
    );
    expect(
      humanizeGatewayError(new Error("AUTH_SESSION_EXPIRED: cookie stale")),
    ).not.toContain("AUTH_SESSION_EXPIRED");
    expect(humanizeGatewayError(new Error("找不到该会话"))).toContain("找不到该对话");
    expect(
      humanizeGatewayError(new GatewayRpcError(-32601, "Method not found")),
    ).toContain("内核版本暂不支持");
    expect(
      humanizeGatewayError(
        new JsonRpcGatewayError("draining", {
          code: 4001,
          data: { reason: "runtime_draining" },
        }),
      ),
    ).toContain("内核正在重启或切换中");
    expect(
      humanizeGatewayError(
        new JsonRpcGatewayError("conflict", {
          code: 4002,
          data: { reason: "revision_conflict" },
        }),
      ),
    ).toContain("其他窗口被修改");

    const bareModelErr = humanizeGatewayError(
      new GatewayRpcError(4001, "model_resolution_failed", {
        reason: "model_resolution_failed",
      }),
    );
    expect(bareModelErr).toContain("无法切换到所选模型");
    expect(bareModelErr).toContain("「账号订阅」");
    expect(bareModelErr).toContain("检查服务商配置与 API 密钥");

    const missingKeyModelErr = humanizeGatewayError(
      new GatewayRpcError(4001, "model_resolution_failed", {
        reason: "model_resolution_failed",
        detail: "DeepSeek is not connected: no API key or login was found for it.",
      }),
    );
    expect(missingKeyModelErr).toContain("无法切换到所选模型");
    expect(missingKeyModelErr).toContain("尚未配置 API 密钥");
    expect(missingKeyModelErr).not.toContain("DeepSeek is not connected");
  });
});
