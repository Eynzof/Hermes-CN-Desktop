import { beforeEach, describe, expect, it } from "vitest";
import {
  __resetSessionModelOverridesForTests,
  forgetSessionModelOverride,
  readSessionModelOverride,
  storedSessionModel,
  rememberSessionModelOverride,
} from "./session-model-override";

describe("session-model-override", () => {
  beforeEach(() => __resetSessionModelOverridesForTests());

  it("returns null when nothing stored", () => {
    expect(readSessionModelOverride("abc")).toBeNull();
  });

  it("round-trips a selection by session id", () => {
    rememberSessionModelOverride("sess-1", {
      model: "deepseek-v4-pro",
      provider: "deepseek",
      providerName: "DeepSeek",
    });
    expect(readSessionModelOverride("sess-1")).toEqual({
      model: "deepseek-v4-pro",
      provider: "deepseek",
      providerName: "DeepSeek",
    });
  });

  it("isolates entries per session id", () => {
    rememberSessionModelOverride("s1", { model: "A", provider: "p" });
    rememberSessionModelOverride("s2", { model: "B", provider: "p" });
    expect(readSessionModelOverride("s1")?.model).toBe("A");
    expect(readSessionModelOverride("s2")?.model).toBe("B");
  });

  it("ignores selections without a model", () => {
    rememberSessionModelOverride("s1", { model: "" });
    expect(readSessionModelOverride("s1")).toBeNull();
  });

  it("forgets on demand", () => {
    rememberSessionModelOverride("s1", { model: "A", provider: "p" });
    forgetSessionModelOverride("s1");
    expect(readSessionModelOverride("s1")).toBeNull();
  });

  it("no-ops on empty session id", () => {
    rememberSessionModelOverride("", { model: "A" });
    expect(readSessionModelOverride("")).toBeNull();
  });
});

it("从当前对话的配置恢复服务商，旧记录缺少有效服务商时仍保留自己的模型名", () => {
  expect(storedSessionModel({ model: "one", model_config: '{"model":"one","provider":"service-a"}' }))
    .toEqual({ model: "one", provider: "service-a" });
  expect(storedSessionModel({ model: "one", model_config: { model: "two", provider: "service-b" } }))
    .toEqual({ model: "one" });
  expect(storedSessionModel({ model: "one", model_config: "legacy" })).toEqual({ model: "one" });
  expect(storedSessionModel(undefined)).toBeNull();
});
