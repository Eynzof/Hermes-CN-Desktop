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

let mockRuntimeInfo: Partial<RuntimeInfo> | undefined;
let mockIsManaged = true;
const mockRefetchRuntimeInfo = vi.fn(async () => ({ data: mockRuntimeInfo }));
const mockConfirm = vi.fn(async () => true);

vi.mock("@/hooks/use-runtime-update", () => ({
  useRuntimeInfo: () => ({ data: mockRuntimeInfo, refetch: mockRefetchRuntimeInfo }),
}));
vi.mock("@/lib/use-confirm", () => ({
  useConfirm: () => ({ confirm: mockConfirm }),
}));
vi.mock("@/lib/runtime", () => ({
  runtime: {
    isManaged: () => mockIsManaged,
  },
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
      currentUpdateState = { ...currentUpdateState, channel: cfg.channel };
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
  cleanup();
  delete window.hermesDesktop;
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

    // Channel segmented control uses Chinese labels only; beta & custom source start collapsed.
    expect(screen.getByRole("radio", { name: "稳定版" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "测试版" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "内测版" })).toBeTruthy();
    expect(screen.queryByLabelText("粘贴内测邀请配置")).toBeNull();
    expect(screen.queryByLabelText(/桌面更新检查地址/)).toBeNull();

    // Masked device ID is visible on stable compact bar and default download channel note is shown.
    expect(screen.getByText(/inst-8f3.*••••c92e/)).toBeTruthy();
    expect(screen.getByText(/默认主下载站（异常自动切备用下载站）/)).toBeTruthy();

    // Partition 2 shows lockstep binding and disabled restore button when no hotfix is active.
    expect(screen.getByText("随应用强绑定")).toBeTruthy();
    expect(screen.getByText("1.0.3-cn.15")).toBeTruthy();
    expect(screen.getByText("随包内嵌")).toBeTruthy();
    expect(screen.getByRole("button", { name: "检查轻量界面热修" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "还原随包界面" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "重新解压当前内置内核" }) as HTMLButtonElement).disabled).toBe(false);

    // Zero standalone kernel upgrade buttons or leaked internal jargon.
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

    // Kernel management and logs links use canonical routes.
    expect(screen.getByRole("link", { name: /前往内核管理/ }).getAttribute("href")).toBe("/kernel");
    expect(screen.getByRole("link", { name: /查看更新日志/ }).getAttribute("href")).toBe("/logs");
  });

  it("handles channel switching, beta invitation expand/save/clear, and canary read-only badge", async () => {
    await mount();

    // Switch to 测试版 auto-expands beta invitation drawer.
    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: "测试版" }));
    });
    expect(window.hermesDesktop!.setUpdateConfig).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "beta" }),
    );
    const textarea = screen.getByLabelText("粘贴内测邀请配置") as HTMLTextAreaElement;
    expect(screen.getByText(/访问令牌仅存系统凭据库/)).toBeTruthy();

    // Clear button resets pasted text.
    fireEvent.change(textarea, { target: { value: "{\"draft\":true}" } });
    expect(textarea.value).toBe("{\"draft\":true}");
    fireEvent.click(screen.getByRole("button", { name: "清空" }));
    expect(textarea.value).toBe("");

    // Valid invitation imports cleanly and updates credential badge.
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

  it("handles custom update source expand/save/reset without legacy runtime fields", async () => {
    await mount();

    fireEvent.click(screen.getByRole("button", { name: /自定义更新源/ }));
    const endpointInput = screen.getByLabelText(/桌面更新检查地址/) as HTMLInputElement;
    const manifestInput = screen.getByLabelText(/备用发布清单地址/) as HTMLInputElement;
    const timeoutInput = screen.getByLabelText(/超时（秒）/) as HTMLInputElement;

    // Rejects non-HTTPS URL with Chinese validation message before IPC.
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

  it("checks lightweight UI hotfix, enables one-step restore when hotfix is active, and re-extracts bundled kernel", async () => {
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

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "重新解压当前内置内核" }));
    });
    expect(mockConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: "重新解压当前内置内核" }),
    );
    expect(window.hermesDesktop!.reinstallManagedRuntime).toHaveBeenCalledOnce();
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

    // Error details stay collapsed initially; expanding reveals redacted detail.
    expect(screen.queryByText(/SHA256 mismatch/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /展开诊断详情/ }));
    expect(screen.getByText("verification_failed")).toBeTruthy();
    expect(screen.getByText(/SHA256 mismatch/)).toBeTruthy();
    expect(screen.queryByText(/\/Users\/enzo\//)).toBeNull();
    expect(screen.queryByText(/abc12345/)).toBeNull();

    // Copy diagnostics redacts sensitive values.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /复制诊断信息/ }));
    });
    const copied = (navigator.clipboard.writeText as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as string;
    expect(copied).toContain("备用下载站");
    expect(copied).not.toContain("/Users/enzo/");
    expect(copied).not.toContain("abc12345");
  });
});
