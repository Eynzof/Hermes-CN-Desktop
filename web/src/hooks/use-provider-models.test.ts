import { afterEach, describe, expect, it, vi } from "vitest";
import { codingPlanModelOptions, providerModelsErrorText, selectProviderModelIds } from "./use-provider-models";
import { LOCAL_NETWORK_PERMISSION_HINT } from "@/lib/local-network-hint";

describe("selectProviderModelIds", () => {
  it("sorts and de-dupes the returned ids", () => {
    const ids = selectProviderModelIds({
      ok: true,
      models: ["qwen2.5-coder:7b", "llama3", "qwen2.5-coder:7b"],
      model_count: 3,
      status_code: 200,
      error: null,
      error_kind: null,
    });
    expect(ids).toEqual(["llama3", "qwen2.5-coder:7b"]);
  });

  it("drops empty ids", () => {
    const ids = selectProviderModelIds({
      ok: true,
      models: ["", "a", ""],
      model_count: 3,
      status_code: 200,
      error: null,
      error_kind: null,
    });
    expect(ids).toEqual(["a"]);
  });

  it("throws the backend error when the probe failed", () => {
    expect(() =>
      selectProviderModelIds({
        ok: false,
        models: [],
        model_count: 0,
        status_code: 401,
        error: "API key rejected (HTTP 401)",
        error_kind: "auth",
      }),
    ).toThrow("API key rejected (HTTP 401)");
  });

  it("falls back to a generic message when ok is false with no error text", () => {
    expect(() =>
      selectProviderModelIds({
        ok: false,
        models: [],
        model_count: 0,
        status_code: null,
        error: null,
        error_kind: null,
      }),
    ).toThrow("获取模型列表失败");
  });
});

describe("providerModelsErrorText", () => {
  it("translates common model discovery failures", () => {
    expect(providerModelsErrorText(new Error("HTTP 404 Not Found"))).toBe(
      "此服务商未提供 /models 端点",
    );
    expect(providerModelsErrorText(new Error("API key rejected (HTTP 401)"))).toBe(
      "API Key 无效或未保存",
    );
  });

  it("keeps an unknown backend error intact", () => {
    expect(providerModelsErrorText(new Error("upstream unavailable"))).toBe("upstream unavailable");
  });

  describe("on macOS", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("points a denied Local Network permission at System Settings", () => {
      vi.stubGlobal("navigator", { platform: "MacIntel", userAgent: "Macintosh" });
      expect(
        providerModelsErrorText(new Error("[Errno 65] No route to host"), "http://192.168.50.2:11434/v1"),
      ).toBe(`无法连接局域网服务。${LOCAL_NETWORK_PERMISSION_HINT}`);
      expect(
        providerModelsErrorText(new Error("[Errno 65] No route to host"), "https://api.deepseek.com/v1"),
      ).toBe("[Errno 65] No route to host");
    });
  });
});

describe("Coding Plan settings model options", () => {
  const preset = ["glm-5.3", "glm-5.1"];
  it("uses the account list, retaining the saved and edited values once", () => {
    expect(codingPlanModelOptions(preset, ["glm-5.3-flashx"], "saved", "glm-5.3-flashx"))
      .toEqual(["glm-5.3-flashx", "saved"]);
  });

  it("uses the preset before discovery or on error and preserves an empty live response", () => {
    expect(codingPlanModelOptions(preset, undefined, "saved", "")).toEqual([...preset, "saved"]);
    expect(codingPlanModelOptions(preset, [], "saved", "saved")).toEqual(["saved"]);
  });

  it("keeps documented plan models when the account list lags a release", () => {
    const included = ["glm-5.4", "glm-5.3", "glm-5.3-flash"];
    expect(codingPlanModelOptions(preset, ["glm-4.7", "glm-5.3"], "", "", included))
      .toEqual(["glm-5.4", "glm-5.3", "glm-5.3-flash", "glm-4.7"]);
    expect(codingPlanModelOptions(preset, undefined, "", "", included)).toEqual(preset);
  });
});
