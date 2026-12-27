// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { __resetUiStoreForTests } from "./ui-store";
import {
  __resetOnboardingStateCacheForTests,
  DEFAULT_ONBOARDING_V2_STATE,
  dismissOnboardingChecklist,
  getPlatformShortcuts,
  hasConfiguredModel,
  hasConnectedImPlatform,
  markOnboardingCompleted,
  markOnboardingSkipped,
  ONBOARDING_V2_STORAGE_KEY,
  readOnboardingState,
  resolveChecklistProgress,
  resolveInitialGuideStep,
  restoreOnboardingChecklist,
  setOnboardingLastStep,
  shouldShowFirstRunChecklist,
  translateOnboardingProbeError,
} from "./onboarding-state";

beforeEach(() => {
  window.localStorage.clear();
  __resetUiStoreForTests();
  __resetOnboardingStateCacheForTests();
});

describe("onboarding-state persistence", () => {
  it("persists step, skip, completion, and checklist dismissal across ui_store and localStorage", () => {
    expect(readOnboardingState()).toEqual(DEFAULT_ONBOARDING_V2_STATE);

    setOnboardingLastStep(2);
    expect(readOnboardingState().lastStep).toBe(2);
    expect(JSON.parse(window.localStorage.getItem(ONBOARDING_V2_STORAGE_KEY) ?? "{}").lastStep).toBe(2);

    markOnboardingSkipped(123456);
    expect(readOnboardingState().skippedAt).toBe(123456);

    dismissOnboardingChecklist();
    expect(readOnboardingState().checklistDismissed).toBe(true);

    // Simulating app restart when ui_store starts empty falls back to localStorage.
    __resetUiStoreForTests();
    __resetOnboardingStateCacheForTests();
    expect(readOnboardingState()).toMatchObject({
      lastStep: 2,
      checklistDismissed: true,
      skippedAt: 123456,
    });

    restoreOnboardingChecklist();
    expect(readOnboardingState().checklistDismissed).toBe(false);

    markOnboardingCompleted(789012);
    expect(readOnboardingState()).toMatchObject({
      lastStep: 3,
      completedAt: 789012,
    });
  });

  it("checks configured model and connected IM platforms accurately", () => {
    expect(hasConfiguredModel(undefined)).toBe(false);
    expect(hasConfiguredModel({ provider: "deepseek", model: "" })).toBe(false);
    expect(hasConfiguredModel({ provider: "", model: "deepseek-v4-flash" })).toBe(false);
    expect(hasConfiguredModel({ provider: " deepseek ", model: " deepseek-v4-flash " })).toBe(true);

    expect(hasConnectedImPlatform(undefined)).toBe(false);
    expect(hasConnectedImPlatform({
      version: "1.0.0",
      release_date: "2026-12-27",
      gateway_running: true,
      gateway_state: "running",
      gateway_exit_reason: null,
      gateway_updated_at: null,
      active_sessions: 0,
      gateway_platforms: {
        feishu: { state: "disconnected", error_code: null, error_message: null, updated_at: null },
      },
    })).toBe(false);
    expect(hasConnectedImPlatform({
      version: "1.0.0",
      release_date: "2026-12-27",
      gateway_running: true,
      gateway_state: "running",
      gateway_exit_reason: null,
      gateway_updated_at: null,
      active_sessions: 0,
      gateway_platforms: {
        feishu: { state: "connected", error_code: null, error_message: null, updated_at: null },
      },
    })).toBe(true);
  });

  it("computes checklist progress and visibility rules", () => {
    const partial = resolveChecklistProgress({
      modelInfo: { provider: "deepseek", model: "deepseek-v4-flash" },
      sessionCount: 0,
      projects: [],
    });
    expect(partial).toMatchObject({
      hasModel: true,
      hasSession: false,
      hasRemoteOrWorkspace: false,
      completedCount: 1,
      allComplete: false,
    });
    expect(shouldShowFirstRunChecklist({ state: DEFAULT_ONBOARDING_V2_STATE, progress: partial })).toBe(true);
    expect(shouldShowFirstRunChecklist({ state: DEFAULT_ONBOARDING_V2_STATE, progress: partial, loading: true })).toBe(false);
    expect(shouldShowFirstRunChecklist({
      state: { ...DEFAULT_ONBOARDING_V2_STATE, checklistDismissed: true },
      progress: partial,
    })).toBe(false);

    const complete = resolveChecklistProgress({
      modelInfo: { provider: "deepseek", model: "deepseek-v4-flash" },
      sessionCount: 2,
      projects: [{ id: "p1", path: "/tmp/demo", name: "demo", folders: ["/tmp/demo"], createdAt: 1, updatedAt: 1 }],
    });
    expect(complete.allComplete).toBe(true);
    expect(shouldShowFirstRunChecklist({ state: DEFAULT_ONBOARDING_V2_STATE, progress: complete })).toBe(false);
  });

  it("resolves initial guide step for replay, resume, and post-model resume", () => {
    expect(resolveInitialGuideStep({
      explicitStep: "2",
      replay: true,
      state: { ...DEFAULT_ONBOARDING_V2_STATE, lastStep: 1 },
      hasModel: false,
    })).toBe(2);

    expect(resolveInitialGuideStep({
      explicitStep: null,
      replay: true,
      state: { ...DEFAULT_ONBOARDING_V2_STATE, lastStep: 3 },
      hasModel: true,
    })).toBe(1);

    expect(resolveInitialGuideStep({
      explicitStep: null,
      replay: false,
      state: { ...DEFAULT_ONBOARDING_V2_STATE, lastStep: 2 },
      hasModel: true,
    })).toBe(3);

    expect(resolveInitialGuideStep({
      explicitStep: null,
      replay: false,
      state: { ...DEFAULT_ONBOARDING_V2_STATE, lastStep: 2 },
      hasModel: false,
    })).toBe(2);
  });

  it("adapts shortcut copy for macOS vs Windows/Linux", () => {
    expect(getPlatformShortcuts("macos")).toMatchObject({
      paste: "⌘V",
      search: "⌘K",
      otherOsSearchHint: "Windows 按 Ctrl+K",
    });
    expect(getPlatformShortcuts("windows")).toMatchObject({
      paste: "Ctrl+V",
      search: "Ctrl+K",
      otherOsSearchHint: "macOS 按 ⌘K",
    });
    expect(getPlatformShortcuts("linux")).toMatchObject({
      paste: "Ctrl+V",
      search: "Ctrl+K",
    });
  });

  it("translates probe errors into friendly Chinese copy", () => {
    expect(translateOnboardingProbeError({
      ok: false,
      latency_ms: 120,
      model_count: 0,
      sample_models: [],
      status_code: 401,
      error: "HTTP 401 Unauthorized",
      error_kind: "auth",
    })).toBe("密钥验证未通过，请检查是否复制完整或余额是否充足。");

    expect(translateOnboardingProbeError({
      ok: false,
      latency_ms: 8000,
      model_count: 0,
      sample_models: [],
      status_code: null,
      error: "Request timed out",
      error_kind: "timeout",
    })).toBe("暂时连不上服务商，请检查网络或代理设置后重试。");

    expect(translateOnboardingProbeError({
      ok: false,
      latency_ms: 210,
      model_count: 0,
      sample_models: [],
      status_code: 404,
      error: "HTTP 404 model not found",
      error_kind: "http",
    })).toBe("未找到该模型名称，建议切换推荐默认模型后再试。");
  });
});
