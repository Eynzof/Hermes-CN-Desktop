// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolsetConfig } from "@hermes/protocol";
import { BrowserSettingsRoute } from "./browser-settings";

const mocks = vi.hoisted(() => ({
  config: {
    data: {
      browser: {
        use_real_profile: true,
        real_profile_autoclose: false,
        headed: false,
        allow_private_urls: true,
        cdp_url: "http://127.0.0.1:9222",
      },
    } as Record<string, unknown> | undefined,
    isLoading: false,
  },
  browserToolset: {
    data: undefined as ToolsetConfig | undefined,
    isLoading: true,
    isError: false,
    error: null as Error | null,
    refetch: vi.fn(),
  },
  selectProvider: {
    mutateAsync: vi.fn(),
    isPending: false,
  },
  toggleToolset: {
    mutate: vi.fn(),
    isPending: false,
  },
  patchConfig: {
    mutateAsync: vi.fn(),
    isPending: false,
  },
  runPostSetup: {
    mutateAsync: vi.fn(),
    isPending: false,
  },
  useToolsPostSetupStatus: vi.fn((_active: boolean, _activationKey?: number) => ({ data: undefined })),
}));

vi.mock("@/hooks/use-profiles", () => ({ useActiveProfileName: () => "default" }));
vi.mock("@/hooks/use-config", () => ({
  useConfig: () => mocks.config,
  usePatchConfig: () => mocks.patchConfig,
}));
vi.mock("@/hooks/use-env", () => ({ useEnvVars: () => ({ data: {} }) }));
vi.mock("@/hooks/use-context-inventory", () => ({
  useToolsets: () => ({ data: [{ name: "browser", enabled: true, configured: true, tools: [] }] }),
  useToggleToolset: () => mocks.toggleToolset,
}));
vi.mock("@/hooks/use-toolset-config", () => ({
  isPostSetupRunning: () => false,
  useRunToolsetPostSetup: () => mocks.runPostSetup,
  useSelectToolsetProvider: () => mocks.selectProvider,
  useToolsetConfig: () => mocks.browserToolset,
  useToolsPostSetupStatus: (active: boolean, activationKey?: number) =>
    mocks.useToolsPostSetupStatus(active, activationKey),
}));

function renderBrowserSettings() {
  return render(
    <JotaiProvider store={createStore()}>
      <MemoryRouter initialEntries={["/browser"]}>
        <BrowserSettingsRoute />
      </MemoryRouter>
    </JotaiProvider>,
  );
}

beforeEach(() => {
  mocks.config = {
    data: {
      browser: {
        use_real_profile: true,
        real_profile_autoclose: false,
        headed: false,
        allow_private_urls: true,
        cdp_url: "http://127.0.0.1:9222",
      },
    },
    isLoading: false,
  };
  mocks.browserToolset = {
    data: undefined,
    isLoading: true,
    isError: false,
    error: null,
    refetch: vi.fn(),
  };
  mocks.selectProvider = { mutateAsync: vi.fn(), isPending: false };
  mocks.toggleToolset = { mutate: vi.fn(), isPending: false };
  mocks.patchConfig = { mutateAsync: vi.fn().mockResolvedValue({ ok: true }), isPending: false };
  mocks.runPostSetup = { mutateAsync: vi.fn().mockResolvedValue({ ok: true }), isPending: false };
  mocks.useToolsPostSetupStatus.mockReset().mockReturnValue({ data: undefined });
  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    backendReady: true,
    currentProfile: "default",
    platformArch: "darwin-arm64",
  };
});

afterEach(() => {
  cleanup();
  delete window.__HERMES_RUNTIME__;
  vi.clearAllMocks();
});

describe("BrowserSettingsRoute progressive rendering (H347)", () => {
  it("shows full-page LoadingState only when both config and browserToolset are loading", () => {
    mocks.config = { data: undefined, isLoading: true };
    mocks.browserToolset = {
      data: undefined,
      isLoading: true,
      isError: false,
      error: null,
      refetch: vi.fn(),
    };

    renderBrowserSettings();

    const loading = screen.getByRole("status");
    expect(loading.getAttribute("data-variant")).toBe("page");
    expect(loading.textContent).toContain("正在加载浏览器配置…");
    expect(screen.queryByText("复用本机真实浏览器档案")).toBeNull();
  });

  it("renders local browser toggles and advanced CDP section immediately while browserToolset is loading", () => {
    renderBrowserSettings();

    // No blank full-page spinner.
    expect(screen.queryByText("正在加载浏览器配置…")).toBeNull();

    // Header badge reflects active engine detection instead of misleading "未选择".
    expect(screen.getByText("启用浏览器自动化")).toBeTruthy();
    expect(screen.getByText("正在检测引擎…")).toBeTruthy();
    expect(screen.queryByText("未选择")).toBeNull();
    expect((screen.getByRole("button", { name: "启用浏览器自动化工具集" }) as HTMLButtonElement).disabled).toBe(false);

    // Compact inline loading indicator sits inside the provider selection card.
    const status = screen.getByRole("status");
    expect(status.getAttribute("data-variant")).toBe("inline");
    expect(status.textContent).toContain("正在检测本地与云端浏览器引擎…");

    // Local profile toggles & advanced CDP section are visible and interactive immediately.
    const realProfileToggle = screen.getByRole("button", { name: "使用已有浏览器档案" }) as HTMLButtonElement;
    expect(realProfileToggle.disabled).toBe(false);
    expect(realProfileToggle.getAttribute("data-on")).toBe("true");
    fireEvent.click(realProfileToggle);
    expect(mocks.patchConfig.mutateAsync).toHaveBeenCalledWith({
      browser: { use_real_profile: false },
    });

    expect(screen.getByText("高级浏览器参数")).toBeTruthy();
    const cdpInput = screen.getByLabelText("CDP 远程调试地址") as HTMLInputElement;
    expect(cdpInput.value).toBe("http://127.0.0.1:9222");
  });

  it("keeps browserToolset error alert and retry button intact without leaving an empty provider card", () => {
    const refetch = vi.fn();
    mocks.browserToolset = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("probe timeout"),
      refetch,
    };

    renderBrowserSettings();

    expect(screen.queryByText("正在检测引擎…")).toBeNull();
    expect(screen.getByText("未选择")).toBeTruthy();
    expect(screen.getByText("无法读取浏览器后端目录")).toBeTruthy();
    expect(screen.getByText("probe timeout")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(screen.getByText("复用本机真实浏览器档案")).toBeTruthy();
  });

  it("disables config-dependent toggles while config is still loading and cached providers are already shown", () => {
    mocks.config = { data: undefined, isLoading: true };
    mocks.browserToolset = {
      data: {
        name: "browser",
        has_category: true,
        providers: [
          {
            name: "Local Chromium",
            badge: "recommended",
            tag: "local",
            env_vars: [],
            requires_nous_auth: false,
            is_active: true,
            status: "ready",
          },
        ],
      },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    };

    renderBrowserSettings();

    expect(screen.queryByText("正在加载浏览器配置…")).toBeNull();
    expect(screen.getByText("本地内置 Chromium")).toBeTruthy();
    expect((screen.getByRole("button", { name: "使用已有浏览器档案" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "自动关闭占用中的原浏览器进程" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "显示浏览器窗口" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "允许访问私有 URL" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("increments post-setup activationKey on repeated clicks so fast or retried installs always re-watch (H353 A-4)", async () => {
    mocks.browserToolset = {
      data: {
        name: "browser",
        has_category: true,
        providers: [
          {
            name: "Local Chromium",
            badge: "recommended",
            tag: "local",
            env_vars: [],
            requires_nous_auth: false,
            is_active: true,
            status: "missing",
            post_setup: "browser",
          },
        ],
      },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    };

    const firstRender = renderBrowserSettings();
    expect(mocks.useToolsPostSetupStatus).toHaveBeenLastCalledWith(false, 0);

    const installBtn = screen.getByRole("button", { name: "一键安装依赖" });
    fireEvent.click(installBtn);
    await vi.waitFor(() => {
      const last = mocks.useToolsPostSetupStatus.mock.calls.at(-1);
      expect(last?.[0]).toBe(true);
      expect(last?.[1]).toBeGreaterThan(0);
    });
    const firstSeq = mocks.useToolsPostSetupStatus.mock.calls.at(-1)?.[1] as number;

    fireEvent.click(installBtn);
    await vi.waitFor(() =>
      expect(mocks.useToolsPostSetupStatus).toHaveBeenLastCalledWith(true, firstSeq + 1),
    );
    expect(mocks.runPostSetup.mutateAsync).toHaveBeenCalledTimes(2);

    // Unmount and remount must keep activationKey strictly monotonic (no cache collision within 30s).
    firstRender.unmount();
    renderBrowserSettings();
    expect(mocks.useToolsPostSetupStatus).toHaveBeenLastCalledWith(false, 0);
    fireEvent.click(screen.getByRole("button", { name: "一键安装依赖" }));
    await vi.waitFor(() =>
      expect(mocks.useToolsPostSetupStatus).toHaveBeenLastCalledWith(true, firstSeq + 2),
    );
  });
});
