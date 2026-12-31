// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HttpError } from "@/lib/http-error";
import {
  __resetCoreLanguageReconcileForTests,
  applyExternalCoreChineseLanguage,
  dismissExternalCoreLanguagePrompt,
  isChineseLanguageId,
  isExternalCoreLanguagePromptDismissed,
  probeExternalCoreLanguage,
  reconcileManagedCoreLanguage,
} from "./core-language-reconcile";

const mockFetchJSON = vi.fn();
const mockPutJSON = vi.fn();

vi.mock("@/lib/transport", () => ({
  fetchJSON: (...args: unknown[]) => mockFetchJSON(...args),
  putJSON: (...args: unknown[]) => mockPutJSON(...args),
}));

describe("core-language-reconcile", () => {
  const originalRuntime = window.__HERMES_RUNTIME__;

  beforeEach(() => {
    mockFetchJSON.mockReset();
    mockPutJSON.mockReset();
    __resetCoreLanguageReconcileForTests();
    window.localStorage.clear();
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      apiBaseUrl: "http://127.0.0.1:49152",
      gatewayUrl: "ws://127.0.0.1:49152/api/ws",
      connectionMode: "managed",
      backendReady: true,
      currentProfile: "default",
    };
  });

  afterEach(() => {
    window.__HERMES_RUNTIME__ = originalRuntime;
    window.localStorage.clear();
    __resetCoreLanguageReconcileForTests();
  });

  it("recognizes simplified and traditional Chinese tags", () => {
    expect(isChineseLanguageId("zh")).toBe(true);
    expect(isChineseLanguageId("zh-CN")).toBe(true);
    expect(isChineseLanguageId("zh_Hant")).toBe(true);
    expect(isChineseLanguageId("chinese")).toBe(true);
    expect(isChineseLanguageId("en")).toBe(false);
    expect(isChineseLanguageId("")).toBe(false);
    expect(isChineseLanguageId(null)).toBe(false);
  });

  it("writes display.language=zh with preserve_language=true when absent on managed profile", async () => {
    mockFetchJSON.mockResolvedValueOnce({ model: { default: "gpt-5" } });
    mockPutJSON.mockResolvedValueOnce({ ok: true });

    const res = await reconcileManagedCoreLanguage("work");
    expect(res).toEqual({ status: "updated", language: "zh" });
    expect(mockFetchJSON).toHaveBeenCalledWith(
      "/api/config?profile=work&include_defaults=false",
      expect.any(Object),
    );
    expect(mockPutJSON).toHaveBeenCalledWith(
      "/api/config?profile=work&preserve_language=true",
      { config: { display: { language: "zh" } } },
      expect.anything(),
    );

    // Second call is idempotent and cached in memory.
    const cached = await reconcileManagedCoreLanguage("work");
    expect(cached).toEqual({ status: "skipped", reason: "cached" });
    expect(mockFetchJSON).toHaveBeenCalledTimes(1);
  });

  it("never overwrites explicit display.language=en on managed profile", async () => {
    mockFetchJSON.mockResolvedValueOnce({ display: { language: "en" } });

    const res = await reconcileManagedCoreLanguage("default");
    expect(res).toEqual({ status: "already_set", language: "en" });
    expect(mockPutJSON).not.toHaveBeenCalled();
  });

  it("degrades silently on older Core 404/405/501 and enterprise readonly 409", async () => {
    mockFetchJSON.mockRejectedValueOnce(
      new HttpError({ status: 404, method: "GET", path: "/api/config", rawBody: "Not Found" }),
    );
    await expect(reconcileManagedCoreLanguage("p1")).resolves.toEqual({ status: "unsupported" });

    mockFetchJSON.mockResolvedValueOnce({});
    mockPutJSON.mockRejectedValueOnce(
      new HttpError({ status: 409, method: "PUT", path: "/api/config", rawBody: "managed read-only" }),
    );
    await expect(reconcileManagedCoreLanguage("p2")).resolves.toEqual({ status: "managed_readonly" });
  });

  it("never silently mutates an attached external Core", async () => {
    window.__HERMES_RUNTIME__ = {
      ...window.__HERMES_RUNTIME__,
      connectionMode: "remote",
      apiBaseUrl: "https://core-a.example.com",
      backendReady: true,
    };

    await expect(reconcileManagedCoreLanguage("default")).resolves.toEqual({
      status: "skipped",
      reason: "not_managed",
    });
    expect(mockFetchJSON).not.toHaveBeenCalled();
    expect(mockPutJSON).not.toHaveBeenCalled();

    // Probe detects unset/non-zh language and asks to prompt once.
    mockFetchJSON.mockResolvedValueOnce({});
    await expect(probeExternalCoreLanguage("default")).resolves.toEqual({
      shouldPrompt: true,
      currentLanguage: null,
    });
    expect(mockPutJSON).not.toHaveBeenCalled();

    // Dismissing persists for this external scope + profile.
    dismissExternalCoreLanguagePrompt("default");
    expect(isExternalCoreLanguagePromptDismissed("default")).toBe(true);
    await expect(probeExternalCoreLanguage("default")).resolves.toEqual({
      shouldPrompt: false,
      currentLanguage: null,
    });
  });

  it("skips prompt when external Core is already Chinese and applies zh when confirmed", async () => {
    window.__HERMES_RUNTIME__ = {
      ...window.__HERMES_RUNTIME__,
      connectionMode: "local",
      apiBaseUrl: "http://127.0.0.1:8642",
      backendReady: true,
    };

    mockFetchJSON.mockResolvedValueOnce({ display: { language: "zh" } });
    await expect(probeExternalCoreLanguage("default")).resolves.toEqual({
      shouldPrompt: false,
      currentLanguage: "zh",
    });

    mockPutJSON.mockResolvedValueOnce({ ok: true });
    await expect(applyExternalCoreChineseLanguage("work")).resolves.toEqual({ ok: true });
    expect(mockPutJSON).toHaveBeenCalledWith(
      "/api/config?profile=work&preserve_language=true",
      { config: { display: { language: "zh" } } },
      expect.anything(),
    );
    expect(isExternalCoreLanguagePromptDismissed("work")).toBe(true);
  });

  it("returns localized Chinese error if external Core refuses language write with 409", async () => {
    window.__HERMES_RUNTIME__ = {
      ...window.__HERMES_RUNTIME__,
      connectionMode: "remote",
      apiBaseUrl: "https://core-ro.example.com",
      backendReady: true,
    };
    mockPutJSON.mockRejectedValueOnce(
      new HttpError({ status: 409, method: "PUT", path: "/api/config", rawBody: "managed config" }),
    );
    const outcome = await applyExternalCoreChineseLanguage("default");
    expect(outcome).toEqual({
      ok: false,
      error: "该外部内核的配置为只读，无法从桌面端修改语言。",
    });
  });
});
