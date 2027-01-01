import { beforeEach, describe, expect, it } from "vitest";
import { JsonRpcGatewayError } from "@hermes/gateway-client";
import { debugBus } from "./debug-bus";
import {
  classifyOperationError,
  formatOperationError,
  localizeRemoteConfigReason,
  stripAuthSessionExpiredPrefix,
} from "./error-normalizer";
import { GatewayRpcError } from "./gateway-client-types";
import { HttpError } from "./http-error";

describe("classifyOperationError (strict domain split)", () => {
  beforeEach(() => debugBus.clear());

  it("never misclassifies REST 404/500/403 operation errors as model-provider failures", () => {
    const err404 = new HttpError({
      status: 404,
      method: "DELETE",
      path: "/api/skills/demo",
      rawBody: '{"detail":"Skill not found"}',
    });
    const res404 = classifyOperationError(err404, { domain: "operation", action: "删除技能" });
    expect(res404.title).toContain("删除技能失败");
    expect(res404.title).not.toContain("模型");

    const err500 = new HttpError({
      status: 500,
      method: "PUT",
      path: "/api/config",
      rawBody: '{"detail":"Internal error"}',
    });
    const res500 = classifyOperationError(err500, { domain: "operation", action: "保存配置" });
    expect(res500.title).toContain("保存配置失败");
    expect(res500.title).not.toContain("模型服务");
    expect(res500.detail).toBe("Internal error");
  });

  it("strips AUTH_SESSION_EXPIRED wire prefix and flags authExpired", () => {
    const stripped = stripAuthSessionExpiredPrefix(
      "AUTH_SESSION_EXPIRED: gateway rejected WebSocket upgrade with HTTP 401",
    );
    expect(stripped.authExpired).toBe(true);
    expect(stripped.text).not.toContain("AUTH_SESSION_EXPIRED");

    const res = classifyOperationError(
      new Error("AUTH_SESSION_EXPIRED: session cookie expired"),
      { domain: "connection" },
    );
    expect(res.authExpired).toBe(true);
    expect(res.title).toContain("登录状态已过期");
    expect(res.title).not.toContain("AUTH_SESSION_EXPIRED");
  });

  it("maps structured RPC codes, canonical refusal reasons, and snake_case proxy/remote-config codes", () => {
    const rpcNotFound = new GatewayRpcError(-32601, "Method not found");
    expect(
      classifyOperationError(rpcNotFound, { domain: "operation", action: "恢复检查点" }).title,
    ).toContain("内核版本暂不支持");

    const draining = new JsonRpcGatewayError("gateway is draining", {
      code: 4001,
      data: { reason: "runtime_draining" },
    });
    expect(classifyOperationError(draining, { domain: "connection" }).title).toContain("重启或切换");

    expect(classifyOperationError(new Error("proxy_invalid_config"), { domain: "operation" }).title).toBe(
      "网络代理配置已损坏",
    );
    expect(localizeRemoteConfigReason("manifest_revision_rollback")).toContain("版本校验未通过");
    expect(localizeRemoteConfigReason("remote_config_mirror_timeout:https://example.com:8000ms")).toContain(
      "镜像超时",
    );
  });

  it("fails closed to Chinese on unmatched English exceptions and preserves detail", () => {
    const raw = new Error("ENOENT: no such file or directory, open '/tmp/foo'");
    const res = classifyOperationError(raw, { domain: "operation", action: "读取文件" });
    expect(res.title).toBe("读取文件失败，请稍后重试");
    expect(res.detail).toContain("ENOENT");
    expect(formatOperationError(raw, "读取文件")).toBe("读取文件失败，请稍后重试");
    // Actions containing the single char "出" or "法" (e.g. 导出 / 退出登录) must still act as action verbs.
    expect(formatOperationError(raw, "导出备份")).toBe("导出备份失败，请稍后重试");
    expect(formatOperationError(raw, "退出登录", "connection")).toBe("退出登录失败，请稍后重试");
  });

  it("passes through clean Chinese errors but rejects Chinese prefixes with English os error tails", () => {
    expect(
      classifyOperationError(new Error("请先填写飞书应用凭证"), { domain: "operation" }).title,
    ).toBe("请先填写飞书应用凭证");

    const tainted = new Error("文件操作失败：No such file or directory (os error 2)");
    const res = classifyOperationError(tainted, { domain: "operation", action: "打开目录" });
    expect(res.title).toBe("打开目录失败，请稍后重试");
    expect(res.detail).toContain("os error 2");
  });

  it("maps model_resolution_failed with and without detail while failing closed on raw English/traces (H353 A-3)", () => {
    const bare = new GatewayRpcError(4001, "model_resolution_failed", {
      reason: "model_resolution_failed",
    });
    const bareRes = classifyOperationError(bare, { domain: "connection" });
    expect(bareRes).toMatchObject({
      code: "model_resolution_failed",
      title: "无法切换到所选模型",
      hint: "请前往「模型」或「账号订阅」检查服务商配置与 API 密钥。",
      retryable: false,
    });

    const missingCreds = new GatewayRpcError(4001, "model_resolution_failed", {
      reason: "model_resolution_failed",
      detail: "OpenAI is not connected: no API key or login was found for it.",
    });
    const credsRes = classifyOperationError(missingCreds, { domain: "connection" });
    expect(credsRes).toMatchObject({
      code: "model_resolution_failed",
      title: "无法切换到所选模型",
      retryable: false,
      detail: "OpenAI is not connected: no API key or login was found for it.",
    });
    expect(credsRes.hint).toContain("尚未配置 API 密钥");
    expect(credsRes.hint).toContain("「账号订阅」");
    expect(credsRes.hint).not.toContain("OpenAI is not connected");

    const unknownProvider = new JsonRpcGatewayError("model_resolution_failed", {
      code: 4001,
      data: {
        reason: "model_resolution_failed",
        detail: "Unknown provider 'custom-relay'. Check 'hermes model' for available providers.",
      },
    });
    const unknownRes = classifyOperationError(unknownProvider, { domain: "connection" });
    expect(unknownRes.title).toBe("无法切换到所选模型");
    expect(unknownRes.hint).toContain("找不到对应的服务商");
    expect(unknownRes.hint).not.toContain("Unknown provider");

    const rawTrace = new GatewayRpcError(4001, "model_resolution_failed", {
      reason: "model_resolution_failed",
      detail: "Traceback (most recent call last):\n  File 'model_switch.py', line 99",
    });
    const traceRes = classifyOperationError(rawTrace, { domain: "connection" });
    expect(traceRes.title).toBe("无法切换到所选模型");
    expect(traceRes.hint).toBe("请前往「模型」或「账号订阅」检查服务商配置与 API 密钥。");
    expect(traceRes.detail).toContain("Traceback");

    // Mixed English+CJK errors must fail closed rather than leaking raw English error text.
    const mixedEnglishCjk = new GatewayRpcError(4001, "model_resolution_failed", {
      reason: "model_resolution_failed",
      detail: "ValueError: invalid endpoint for provider '我的中转'",
    });
    const mixedRes = classifyOperationError(mixedEnglishCjk, { domain: "connection" });
    expect(mixedRes.title).toBe("无法切换到所选模型");
    expect(mixedRes.hint).toBe("请前往「模型」或「账号订阅」检查服务商配置与 API 密钥。");
    expect(mixedRes.hint).not.toContain("ValueError");
    expect(mixedRes.detail).toContain("ValueError");
  });
});
