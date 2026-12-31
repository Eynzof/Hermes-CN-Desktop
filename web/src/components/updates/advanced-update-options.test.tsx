// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  RuntimeControlResult,
  RuntimeInfo,
  SoftwareUpdateState,
  UpdateConfig,
  UpdateConfigSnapshot,
  UpdateCredentialStatus,
} from "@hermes/protocol";
import { acceptSoftwareUpdateState, INITIAL_UPDATE_STATE } from "@/lib/software-update";
import { defaultUpdateConfig } from "@/lib/update-config";

const OFFICIAL_RELEASE_ENDPOINT =
  "https://hot-update.hermesagent.org.cn/v1/check/{{channel}}/{{target}}/{{arch}}/{{current_version}}";

let mockRuntimeInfo: Partial<RuntimeInfo> | undefined;
let mockIsManaged = true;
const mockRefetchRuntimeInfo = vi.fn(async () => ({ data: mockRuntimeInfo }));
const mockConfirm = vi.fn(async () => true);
const mockApplyRuntimeControlResult = vi.fn();
const mockRefreshGatewayUrl = vi.fn(async () => "ws://127.0.0.1:9120/api/ws");
const mockForceExistingGatewayReconnect = vi.fn();

vi.mock("@/hooks/use-runtime-update", () => ({
  useRuntimeInfo: () => ({ data: mockRuntimeInfo, refetch: mockRefetchRuntimeInfo }),
}));
vi.mock("@/lib/use-confirm", () => ({
  useConfirm: () => ({ confirm: mockConfirm }),
}));
vi.mock("@/lib/runtime", () => ({
  runtime: {
    isManaged: () => mockIsManaged,
    applyRuntimeControlResult: (...args: unknown[]) => mockApplyRuntimeControlResult(...args),
    refreshGatewayUrl: () => mockRefreshGatewayUrl(),
  },
}));
vi.mock("@/lib/gateway-client", () => ({
  forceExistingGatewayReconnect: (...args: unknown[]) => mockForceExistingGatewayReconnect(...args),
}));

import { AdvancedUpdateOptions } from "./advanced-update-options";

let currentUpdateState: SoftwareUpdateState;
let currentConfig: UpdateConfig;
let currentCredStatus: UpdateCredentialStatus;

function makeSnapshot(cfg: UpdateConfig): UpdateConfigSnapshot {
  return {
    ok: true,
    config: cfg,
    path: "/Users/tester/hermes/update-config.json",
    effectiveReleaseManifestUrl: cfg.releaseManifestUrl,
  };
}

beforeEach(() => {
  mockIsManaged = true;
  mockConfirm.mockReset().mockResolvedValue(true);
  mockRefetchRuntimeInfo.mockReset().mockResolvedValue({ data: mockRuntimeInfo });
  mockApplyRuntimeControlResult.mockReset();
  mockRefreshGatewayUrl.mockReset().mockResolvedValue("ws://127.0.0.1:9120/api/ws");
  mockForceExistingGatewayReconnect.mockReset();
  mockRuntimeInfo = {
    packaged: true,
    current: {
      runtimeVersion: "1.0.3-cn.15",
      kernelVersion: "1.0.3",
      source: "bundled",
    } as RuntimeInfo["current"],
  };
  currentConfig = {
    ...defaultUpdateConfig(),
    deviceId: "inst-8f3a9d21-0c41-4e7a-9b10-c92e",
  };
  currentCredStatus = {
    configured: false,
    deviceId: currentConfig.deviceId,
    channel: "stable",
    storage: "system-credential-store",
  };
  currentUpdateState = {
    ...INITIAL_UPDATE_STATE,
    currentVersion: "1.1.1",
    uiVersion: "1.1.1",
    uiHotfixActive: false,
    uiHotfixInstalledAt: null,
    channel: "stable",
    customSource: false,
    checkedAt: Date.parse("2026-12-31T07:18:42Z"),
    downloadSource: "主下载站",
  };
  acceptSoftwareUpdateState(currentUpdateState);

  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: vi.fn(async () => undefined) },
  });

  window.hermesDesktop = {
    softwareUpdateSnapshot: vi.fn(async () => currentUpdateState),
    softwareUpdateCheck: vi.fn(async () => currentUpdateState),
    softwareUpdateRollback: vi.fn(async () => ({
      ...currentUpdateState,
      phase: "completed" as const,
      uiHotfixActive: false,
      uiVersion: currentUpdateState.currentVersion,
      uiHotfixInstalledAt: null,
      reloadRequired: false,
    })),
    getUpdateConfig: vi.fn(async () => makeSnapshot(currentConfig)),
    setUpdateConfig: vi.fn(async (cfg: UpdateConfig) => {
      currentConfig = cfg;
      const isCustom =
        (Boolean(cfg.shellUpdaterEndpoint.trim()) && cfg.shellUpdaterEndpoint.trim() !== OFFICIAL_RELEASE_ENDPOINT) ||
        (Boolean(cfg.releaseManifestUrl.trim()) && cfg.releaseManifestUrl.trim() !== defaultUpdateConfig().releaseManifestUrl);
      currentUpdateState = { ...currentUpdateState, channel: cfg.channel, customSource: isCustom };
      return makeSnapshot(cfg);
    }),
    importUpdateInvitation: vi.fn(async (input) => {
      currentConfig = {
        ...currentConfig,
        channel: input.channel,
        deviceId: input.deviceId,
        shellUpdaterEndpoint: input.endpoint,
      };
      currentCredStatus = {
        configured: true,
        deviceId: input.deviceId,
        channel: input.channel,
        storage: "system-credential-store",
      };
      currentUpdateState = {
        ...currentUpdateState,
        channel: input.channel,
        customSource: input.endpoint !== OFFICIAL_RELEASE_ENDPOINT,
      };
      return makeSnapshot(currentConfig);
    }),
    getUpdateCredentialStatus: vi.fn(async () => currentCredStatus),
    reinstallManagedRuntime: vi.fn(async (): Promise<RuntimeControlResult> => ({
      ok: true,
      guideState: "completed",
      installed: true,
      running: true,
      backendReady: true,
      lifecycleState: "running",
      desiredState: "running",
    })),
  } as unknown as typeof window.hermesDesktop;
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  delete window.hermesDesktop;
  delete window.__HERMES_RUNTIME__;
});

async function mount(props: { offlineMode?: boolean } = {}) {
  await act(async () => {
    render(
      <MemoryRouter>
        <AdvancedUpdateOptions {...props} />
      </MemoryRouter>,
    );
  });
}

describe("AdvancedUpdateOptions (H318 three-partition redesign)", () => {
  it("renders all 3 partitions in Chinese with zero standalone kernel upgrade controls or developer jargon", async () => {
    await mount();

    expect(screen.getByRole("heading", { name: "更新渠道与内测接入" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "版本绑定与本机恢复" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "更新诊断" })).toBeTruthy();

    expect(screen.getByRole("radio", { name: "稳定版" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "测试版" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "内测版" })).toBeTruthy();
    expect(screen.queryByLabelText("粘贴内测邀请配置")).toBeNull();
    expect(screen.queryByLabelText(/桌面更新检查地址/)).toBeNull();

    expect(screen.getByText(/inst-8f3.*••••c92e/)).toBeTruthy();
    expect(screen.getByText(/默认主下载站（异常自动切备用下载站）/)).toBeTruthy();

    expect(screen.getByText("随应用强绑定")).toBeTruthy();
    expect(screen.getByText("1.0.3-cn.15")).toBeTruthy();
    expect(screen.getByText("随包内嵌")).toBeTruthy();
    expect(screen.getByRole("button", { name: "检查轻量界面热修" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "还原随包界面" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "重新解压当前内置内核" }) as HTMLButtonElement).disabled).toBe(false);

    const text = document.body.textContent ?? "";
    for (const forbidden of [
      "检查内核更新",
      "下载内核更新",
      "恢复上一版内核",
      "shellUpdaterEndpoint",
      "runtimeBaseUrl",
      "runtimeManifestUrl",
      "Cloudflare",
      "R2",
      "CNB",
      "prototype",
      "internal",
    ]) {
      expect(text).not.toContain(forbidden);
    }

    expect(screen.getByRole("link", { name: /前往内核管理/ }).getAttribute("href")).toBe("/kernel");
    expect(screen.getByRole("link", { name: /查看更新日志/ }).getAttribute("href")).toBe("/logs");
  });

  it("handles channel switching, beta invitation expand/save/clear, and canary read-only badge", async () => {
    await mount();

    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: "测试版" }));
    });
    expect(window.hermesDesktop!.setUpdateConfig).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "beta" }),
    );
    const textarea = screen.getByLabelText("粘贴内测邀请配置") as HTMLTextAreaElement;
    expect(screen.getByText(/访问令牌仅存系统凭据库/)).toBeTruthy();

    fireEvent.change(textarea, { target: { value: "{\"draft\":true}" } });
    expect(textarea.value).toBe("{\"draft\":true}");
    fireEvent.click(screen.getByRole("button", { name: "清空" }));
    expect(textarea.value).toBe("");

    const invitation = JSON.stringify({
      schemaVersion: 1,
      endpoint: "https://hot-update-staging.hermesagent.org.cn/v1/check/{{channel}}/{{target}}/{{arch}}/{{current_version}}",
      channel: "canary",
      deviceId: "dev-tester-mac-88a1-4b19",
      token: "tok_secret_value",
    });
    fireEvent.change(textarea, { target: { value: invitation } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "导入邀请配置" }));
    });

    expect(window.hermesDesktop!.importUpdateInvitation).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "canary", deviceId: "dev-tester-mac-88a1-4b19" }),
    );
    await waitFor(() => {
      expect(screen.getByText("凭据已存系统凭据库")).toBeTruthy();
      expect(screen.getByText("预览通道")).toBeTruthy();
      expect(screen.getByRole("radio", { name: "内测版" }).getAttribute("aria-checked")).toBe("true");
    });

    // Saving a non-channel field preserves original "canary" channel without silently rewriting to "prototype".
    fireEvent.click(screen.getByRole("button", { name: /自定义更新源/ }));
    fireEvent.change(screen.getByLabelText(/超时（秒）/), { target: { value: "25" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "保存并测试连接" }));
    });
    expect(window.hermesDesktop!.setUpdateConfig).toHaveBeenLastCalledWith(
      expect.objectContaining({ channel: "canary", timeoutSeconds: 25 }),
    );
  });

  it("handles custom update source expand/save/reset and rejects fractional timeout (P2-1)", async () => {
    await mount();

    fireEvent.click(screen.getByRole("button", { name: /自定义更新源/ }));
    const endpointInput = screen.getByLabelText(/桌面更新检查地址/) as HTMLInputElement;
    const manifestInput = screen.getByLabelText(/备用发布清单地址/) as HTMLInputElement;
    const timeoutInput = screen.getByLabelText(/超时（秒）/) as HTMLInputElement;
    expect(timeoutInput.getAttribute("step")).toBe("1");

    // Rejects fractional timeout before IPC.
    fireEvent.change(timeoutInput, { target: { value: "10.5" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "保存并测试连接" }));
    });
    expect(screen.getByText(/整数/)).toBeTruthy();
    expect(window.hermesDesktop!.setUpdateConfig).not.toHaveBeenCalled();

    // Rejects non-HTTPS URL with Chinese validation message before IPC.
    fireEvent.change(timeoutInput, { target: { value: "10" } });
    fireEvent.change(manifestInput, { target: { value: "http://insecure.example/latest.json" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "保存并测试连接" }));
    });
    expect(screen.getByText(/备用发布清单地址必须使用 HTTPS 地址/)).toBeTruthy();
    expect(window.hermesDesktop!.setUpdateConfig).not.toHaveBeenCalled();

    // Saves valid custom manifest + timeout and triggers connection check.
    fireEvent.change(endpointInput, { target: { value: "" } });
    fireEvent.change(manifestInput, { target: { value: "https://mirror.example.cn/hermes/latest.json" } });
    fireEvent.change(timeoutInput, { target: { value: "20" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "保存并测试连接" }));
    });
    expect(window.hermesDesktop!.setUpdateConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        releaseManifestUrl: "https://mirror.example.cn/hermes/latest.json",
        timeoutSeconds: 20,
      }),
    );
    expect(window.hermesDesktop!.softwareUpdateCheck).toHaveBeenCalled();

    // Reset restores default source.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "恢复默认源" }));
    });
    expect(window.hermesDesktop!.setUpdateConfig).toHaveBeenLastCalledWith(
      expect.objectContaining({
        shellUpdaterEndpoint: "",
        releaseManifestUrl: defaultUpdateConfig().releaseManifestUrl,
        timeoutSeconds: defaultUpdateConfig().timeoutSeconds,
      }),
    );
    expect(screen.getByText(/已恢复默认主下载站与备用下载站/)).toBeTruthy();
  });

  it("treats official release shellUpdaterEndpoint with state.customSource=false as default source and keeps unsaved drafts out of diagnostics (P0-2)", async () => {
    currentConfig = {
      ...defaultUpdateConfig(),
      deviceId: "inst-8f3a9d21-0c41-4e7a-9b10-c92e",
      shellUpdaterEndpoint: OFFICIAL_RELEASE_ENDPOINT,
    };
    currentUpdateState = {
      ...currentUpdateState,
      customSource: false,
      downloadSource: "主下载站",
    };
    acceptSoftwareUpdateState(currentUpdateState);
    // Simulate Rust release build apply_env_overrides() auto-filling the official default endpoint on reset.
    (window.hermesDesktop!.setUpdateConfig as ReturnType<typeof vi.fn>).mockImplementation(
      async (cfg: UpdateConfig) => {
        const effective: UpdateConfig = {
          ...cfg,
          shellUpdaterEndpoint:
            cfg.channel === "stable" && !cfg.shellUpdaterEndpoint.trim()
              ? OFFICIAL_RELEASE_ENDPOINT
              : cfg.shellUpdaterEndpoint,
        };
        currentConfig = effective;
        currentUpdateState = {
          ...currentUpdateState,
          channel: effective.channel,
          customSource:
            effective.shellUpdaterEndpoint !== OFFICIAL_RELEASE_ENDPOINT ||
            effective.releaseManifestUrl !== defaultUpdateConfig().releaseManifestUrl,
        };
        return makeSnapshot(effective);
      },
    );

    await mount();

    // Must NOT show custom mirror badge; diagnostics must show 主下载站.
    expect(screen.getByText(/默认主下载站（异常自动切备用下载站）/)).toBeTruthy();
    expect(screen.queryByText("当前使用自定义镜像")).toBeNull();
    expect(screen.getByText("主下载站")).toBeTruthy();

    // Expanding custom source keeps endpoint input empty (shows placeholder instead of official default URL).
    fireEvent.click(screen.getByRole("button", { name: /自定义更新源/ }));
    const endpointInput = screen.getByLabelText(/桌面更新检查地址/) as HTMLInputElement;
    expect(endpointInput.value).toBe("");

    // Typing unsaved draft must NOT pollute Partition 3 diagnostics.
    fireEvent.change(endpointInput, {
      target: { value: "https://hot-update-staging.hermesagent.org.cn/v1/check/a/b/c/d" },
    });
    expect(screen.getByText("主下载站")).toBeTruthy();
    expect(screen.queryByText("自定义镜像")).toBeNull();

    // Clicking 恢复默认源 stays in default mode even when Rust echoes back OFFICIAL_RELEASE_ENDPOINT.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "恢复默认源" }));
    });
    expect((screen.getByLabelText(/桌面更新检查地址/) as HTMLInputElement).value).toBe("");
    expect(screen.getByText("主下载站")).toBeTruthy();
    expect(screen.queryByText("自定义镜像")).toBeNull();
  });

  it("toggles beta invitation drawer without mutating persisted channel on beta/prototype/canary (P1-1)", async () => {
    currentConfig = {
      ...defaultUpdateConfig(),
      channel: "canary",
      deviceId: "dev-canary-88a1-4b19",
    };
    currentUpdateState = {
      ...currentUpdateState,
      channel: "canary",
    };
    acceptSoftwareUpdateState(currentUpdateState);
    await mount();

    const setCfgSpy = window.hermesDesktop!.setUpdateConfig as ReturnType<typeof vi.fn>;
    const toggleBtn = screen.getByRole("button", { name: /内测邀请配置/ });

    // Open and close drawer repeatedly on canary — must NEVER call setUpdateConfig.
    fireEvent.click(toggleBtn);
    expect(screen.getByLabelText("粘贴内测邀请配置")).toBeTruthy();
    fireEvent.click(toggleBtn);
    expect(screen.queryByLabelText("粘贴内测邀请配置")).toBeNull();
    expect(setCfgSpy).not.toHaveBeenCalled();
    expect(screen.getByText("预览通道")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "内测版" }).getAttribute("aria-checked")).toBe("true");

    // Switching to beta auto-opens drawer; clicking toggle collapses it without writing stable!
    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: "测试版" }));
    });
    expect(setCfgSpy).toHaveBeenCalledTimes(1);
    expect(setCfgSpy).toHaveBeenLastCalledWith(expect.objectContaining({ channel: "beta" }));
    expect(screen.getByLabelText("粘贴内测邀请配置")).toBeTruthy();

    fireEvent.click(toggleBtn);
    expect(screen.queryByLabelText("粘贴内测邀请配置")).toBeNull();
    expect(setCfgSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("radio", { name: "测试版" }).getAttribute("aria-checked")).toBe("true");
  });

  it("surfaces config load and channel switch errors visibly, disables channel selector before load, rolls back on failure, and blocks import while busy (P1-2)", async () => {
    // 1. Config load failure stays visible even when custom source drawer is collapsed & disables channel switching.
    (window.hermesDesktop!.getUpdateConfig as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("读取磁盘失败"),
    );
    await mount();
    expect(screen.getByText(/读取磁盘失败/)).toBeTruthy();
    expect((screen.getByRole("radio", { name: "测试版" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /自定义更新源/ }));
    expect((screen.getByRole("button", { name: "保存并测试连接" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "恢复默认源" }) as HTMLButtonElement).disabled).toBe(true);
    expect(window.hermesDesktop!.setUpdateConfig).not.toHaveBeenCalled();

    cleanup();

    // 2. Loaded config: unsaved custom draft must not be mixed into channel switch, and IPC failure rolls back selection visibly.
    (window.hermesDesktop!.setUpdateConfig as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("写入配置失败"),
    );
    await mount();

    fireEvent.click(screen.getByRole("button", { name: /自定义更新源/ }));
    fireEvent.change(screen.getByLabelText(/桌面更新检查地址/), {
      target: { value: "https://hot-update-staging.hermesagent.org.cn/v1/check/a/b/c/d" },
    });
    // Collapse custom source drawer before triggering channel switch.
    fireEvent.click(screen.getByRole("button", { name: /自定义更新源/ }));
    expect(screen.queryByLabelText(/桌面更新检查地址/)).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: "测试版" }));
    });
    // Sent savedConfig's shellUpdaterEndpoint (""), NOT the unsaved draft URL.
    expect(window.hermesDesktop!.setUpdateConfig).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "beta", shellUpdaterEndpoint: "" }),
    );
    // Selection rolled back to 稳定版 and error is visibly rendered even with custom drawer closed.
    expect(screen.getByRole("radio", { name: "稳定版" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText(/写入配置失败/)).toBeTruthy();

    // 3. Import invitation button disables while updateBusy is true.
    fireEvent.click(screen.getByRole("button", { name: /内测邀请配置/ }));
    fireEvent.change(screen.getByLabelText("粘贴内测邀请配置"), {
      target: { value: "{\"schemaVersion\":1}" },
    });
    expect((screen.getByRole("button", { name: "导入邀请配置" }) as HTMLButtonElement).disabled).toBe(false);
    await act(async () => {
      acceptSoftwareUpdateState({ ...currentUpdateState, phase: "checking" });
    });
    expect((screen.getByRole("button", { name: "导入邀请配置" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("radio", { name: "测试版" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("checks lightweight UI hotfix, restores bundled UI when hotfix active, and syncs gateway/PE reload on bundled kernel re-extract (P0-1)", async () => {
    currentUpdateState = {
      ...currentUpdateState,
      uiVersion: "1.1.1-ui.2",
      uiHotfixActive: true,
      uiHotfixInstalledAt: "2026-12-31T06:20:00Z",
    };
    acceptSoftwareUpdateState(currentUpdateState);
    await mount();

    expect(screen.getByText("热修补丁生效")).toBeTruthy();
    expect(screen.getByText("v1.1.1-ui.2")).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "检查轻量界面热修" }));
    });
    expect(window.hermesDesktop!.softwareUpdateCheck).toHaveBeenCalledWith("ui");

    const restoreBtn = screen.getByRole("button", { name: "还原随包界面" }) as HTMLButtonElement;
    expect(restoreBtn.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(restoreBtn);
    });
    expect(mockConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: "还原随包界面", danger: true }),
    );
    expect(window.hermesDesktop!.softwareUpdateRollback).toHaveBeenCalledWith("ui");

    // Online reinstall success: applies control result, refreshes rotated gateway token, and reconnects WS.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "重新解压当前内置内核" }));
    });
    expect(mockConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: "重新解压当前内置内核" }),
    );
    expect(window.hermesDesktop!.reinstallManagedRuntime).toHaveBeenCalledOnce();
    expect(mockApplyRuntimeControlResult).toHaveBeenCalledWith(
      expect.objectContaining({ ok: true, backendReady: true }),
    );
    expect(mockRefreshGatewayUrl).toHaveBeenCalledOnce();
    expect(mockForceExistingGatewayReconnect).toHaveBeenCalledWith("reinstall-managed-runtime");

    // Online reinstall failure: STILL applies control result, does NOT refresh gateway or reconnect.
    mockApplyRuntimeControlResult.mockReset();
    mockRefreshGatewayUrl.mockReset();
    mockForceExistingGatewayReconnect.mockReset();
    (window.hermesDesktop!.reinstallManagedRuntime as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: false,
      guideState: "completed",
      installed: true,
      running: false,
      backendReady: false,
      lifecycleState: "error",
      desiredState: "running",
      error: "解压校验失败",
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "重新解压当前内置内核" }));
    });
    expect(mockApplyRuntimeControlResult).toHaveBeenCalledWith(
      expect.objectContaining({ ok: false, lifecycleState: "error" }),
    );
    expect(mockRefreshGatewayUrl).not.toHaveBeenCalled();
    expect(mockForceExistingGatewayReconnect).not.toHaveBeenCalled();
    expect(screen.getByText(/解压校验失败/)).toBeTruthy();

    // PE offline recovery success: applies control result, refreshes gateway, and reloads after 350ms to exit OfflineShell.
    cleanup();
    vi.useFakeTimers();
    const reloadSpy = vi.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...window.location, reload: reloadSpy },
    });
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "managed",
      backendReady: false,
    };
    mockApplyRuntimeControlResult.mockReset();
    mockRefreshGatewayUrl.mockReset().mockResolvedValue("ws://127.0.0.1:9120/api/ws");
    mockForceExistingGatewayReconnect.mockReset();
    await mount({ offlineMode: true });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "重新解压当前内置内核" }));
    });
    expect(mockApplyRuntimeControlResult).toHaveBeenCalledWith(
      expect.objectContaining({ ok: true, backendReady: true }),
    );
    expect(mockRefreshGatewayUrl).toHaveBeenCalledOnce();
    expect(mockForceExistingGatewayReconnect).toHaveBeenCalledWith("reinstall-managed-runtime");
    expect(reloadSpy).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(350);
    });
    expect(reloadSpy).toHaveBeenCalledOnce();
  });

  it("renders Chinese diagnostics with collapsible error details, redacted copy, and PE offline log route", async () => {
    currentUpdateState = {
      ...currentUpdateState,
      phase: "error",
      downloadSource: "github-release",
      error: {
        code: "verification_failed",
        message: "更新包验证未通过，请重新下载。",
        detail: "SHA256 mismatch at /Users/enzo/secret token=abc12345",
      },
    };
    acceptSoftwareUpdateState(currentUpdateState);
    await mount({ offlineMode: true });

    expect(screen.getByRole("link", { name: /查看更新日志/ }).getAttribute("href")).toBe("/debug");
    expect(screen.getByText("备用下载站")).toBeTruthy();
    expect(screen.getByText("未完成")).toBeTruthy();

    expect(screen.queryByText(/SHA256 mismatch/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /展开诊断详情/ }));
    expect(screen.getByText("verification_failed")).toBeTruthy();
    expect(screen.getByText(/SHA256 mismatch/)).toBeTruthy();
    expect(screen.queryByText(/\/Users\/enzo\//)).toBeNull();
    expect(screen.queryByText(/abc12345/)).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /复制诊断信息/ }));
    });
    const copied = (navigator.clipboard.writeText as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as string;
    expect(copied).toContain("备用下载站");
    expect(copied).not.toContain("/Users/enzo/");
    expect(copied).not.toContain("abc12345");
  });
});
