// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  TCC_RESET_COMMAND,
  formatVersionTag,
  isUnsupportedDesktopIpcError,
  type ComputerUseDriverInfo,
  type ComputerUseInstallProgressPayload,
  type ComputerUseStatus,
} from "@/lib/computer-use";
import { ComputerUseRoute } from "./computer-use";

const transportMocks = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  putJSON: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: transportMocks.fetchJSON,
  postJSON: transportMocks.postJSON,
  putJSON: transportMocks.putJSON,
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

vi.mock("@/lib/telemetry-hooks", () => ({
  trackToolsetConfigured: vi.fn(),
}));

function LocationEcho() {
  const loc = useLocation();
  return <div data-testid="loc">{loc.pathname}</div>;
}

function renderComputerUse() {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/computer-use"]}>
        <Routes>
          <Route path="/computer-use" element={<ComputerUseRoute />} />
          <Route path="/security" element={<LocationEcho />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const WIN_DRIVER_INFO: ComputerUseDriverInfo = {
  platform: "win32",
  arch: "x64",
  version: "0.52.0",
  assetName: "cua-driver-0.52.0-win32-x64.zip",
  expectedSha256: "788178cb00112233445566778899aabbccddeeff00112233445566778cdd50af",
  packageSizeBytes: Math.round(30.8 * 1024 * 1024),
  mirrorUrl: "https://cnb.cool/Hermes-Agent-CN-Community/releases/cua-driver.zip",
  upstreamUrl: "https://github.com/trycua/cua/releases/download/v0.52.0/cua-driver.zip",
  managedBinaryPath: "C:\\Users\\demo\\AppData\\Local\\hermes\\store\\cua-driver.exe",
  installedByDesktop: false,
  activeGatewayHasManagedEnv: true,
};

const MAC_DRIVER_INFO: ComputerUseDriverInfo = {
  platform: "darwin",
  arch: "arm64",
  version: "0.52.0",
  assetName: "cua-driver-0.52.0-darwin-arm64.tar.gz",
  expectedSha256: "19e5e65200112233445566778899aabbccddeeff00112233445566778480f61d",
  packageSizeBytes: Math.round(66.2 * 1024 * 1024),
  mirrorUrl: "https://cnb.cool/Hermes-Agent-CN-Community/releases/cua-driver-mac.tar.gz",
  upstreamUrl: "https://github.com/trycua/cua/releases/download/v0.52.0/cua-driver-mac.tar.gz",
  managedBinaryPath: "/Users/demo/.hermes/store/cua-driver/CuaDriver.app",
  installedByDesktop: true,
  activeGatewayHasManagedEnv: true,
};

function makeStatus(overrides: Partial<ComputerUseStatus> = {}): ComputerUseStatus {
  return {
    platform: "win32",
    platform_supported: true,
    installed: false,
    version: null,
    ready: null,
    can_grant: false,
    checks: [],
    accessibility: null,
    screen_recording: null,
    screen_recording_capturable: null,
    source: null,
    error: null,
    ...overrides,
  };
}

interface MockBackendState {
  status: ComputerUseStatus;
  config: Record<string, any>;
  toolsetEnabled: boolean;
  postSetupStatus: { running: boolean; status?: string; exit_code?: number | null; lines?: string[]; error?: string | null };
  grantStatus: { running: boolean; status?: string; exit_code?: number | null; lines?: string[]; error?: string | null };
  postSetupStatusError?: Error | null;
  grantStatusError?: Error | null;
}

function wireBackend(state: MockBackendState) {
  transportMocks.fetchJSON.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/tools/computer-use/status")) return state.status;
    if (path.startsWith("/api/config/defaults")) return { approvals: { mode: "smart" } };
    if (path.startsWith("/api/config")) return state.config;
    if (path.startsWith("/api/tools/toolsets")) {
      return [
        {
          name: "computer_use",
          label: "Computer Use",
          description: "Desktop GUI automation",
          platform: "cli",
          enabled: state.toolsetEnabled,
          available: state.toolsetEnabled,
          configured: state.status.installed,
          tools: ["computer_use"],
        },
      ];
    }
    if (path.startsWith("/api/actions/tools-post-setup/status")) {
      if (state.postSetupStatusError) throw state.postSetupStatusError;
      return state.postSetupStatus;
    }
    if (path.startsWith("/api/actions/computer-use-grant/status")) {
      if (state.grantStatusError) throw state.grantStatusError;
      return state.grantStatus;
    }
    return {};
  });

  transportMocks.putJSON.mockImplementation(async (path: string, body: any) => {
    if (path.startsWith("/api/tools/toolsets/computer_use")) {
      state.toolsetEnabled = Boolean(body?.enabled);
      return { ok: true };
    }
    if (path.startsWith("/api/config")) {
      if (body?.config?.computer_use) {
        state.config = {
          ...state.config,
          computer_use: {
            ...(state.config.computer_use ?? {}),
            ...body.config.computer_use,
          },
        };
      }
      return { ok: true };
    }
    return { ok: true };
  });

  transportMocks.postJSON.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/tools/computer-use/permissions/grant")) {
      return { ok: true, status: "started", action: "computer-use-grant" };
    }
    if (path.startsWith("/api/tools/toolsets/computer_use/post-setup")) {
      return { ok: true, status: "started", key: "cua_driver" };
    }
    return { ok: true };
  });
}

describe("ComputerUseRoute", () => {
  beforeEach(() => {
    transportMocks.fetchJSON.mockReset();
    transportMocks.postJSON.mockReset();
    transportMocks.putJSON.mockReset();
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "managed",
      backendReady: true,
      currentProfile: "default",
      hostPlatform: "win32",
      hostArch: "x64",
    };
  });

  afterEach(() => {
    cleanup();
    delete window.__HERMES_RUNTIME__;
    delete window.hermesDesktop;
  });

  it("renders Windows uninstalled state with no macOS permissions card, disabled master switch, CN mirror metadata, and honest guardrails", async () => {
    wireBackend({
      status: makeStatus({ platform: "win32", installed: false, can_grant: false }),
      config: { approvals: { mode: "smart" } },
      toolsetEnabled: false,
      postSetupStatus: { running: false, status: "idle" },
      grantStatus: { running: false, status: "idle" },
    });

    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      computerUseDriverInfo: vi.fn().mockResolvedValue(WIN_DRIVER_INFO),
      computerUseInstallDriver: vi.fn(),
      computerUseUninstallDriver: vi.fn(),
      onComputerUseInstallProgress: vi.fn(() => () => {}),
    };

    renderComputerUse();

    expect(await screen.findByTestId("computer-use-uninstalled-view")).toBeTruthy();
    expect(screen.getByTestId("computer-use-overview-badge").textContent).toContain("未安装");
    expect(screen.getByTestId("computer-use-no-grant-note").textContent).toContain("当前系统无需额外系统授权");
    expect(screen.queryByTestId("computer-use-mac-perms-card")).toBeNull();

    // Master switch stays disabled prior to driver installation so frozen Core post-setup is never triggered.
    const masterSwitch = screen.getByTestId("computer-use-master-toggle") as HTMLButtonElement;
    expect(masterSwitch.disabled).toBe(true);
    expect(screen.getByText("30.8 MB")).toBeTruthy();
    expect(screen.getByText("国内加速镜像")).toBeTruthy();
    expect(screen.getByText("SHA-256: 788178cb…cdd50af")).toBeTruthy();

    // Honest guardrails: no fake delivery_mode radiogroup, Windows hard-blocked combos, no_overlay defaults to false on win32.
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.getByText("默认后台投递不打断当前窗口，前台接管需单独审批")).toBeTruthy();
    const noOverlayToggle = screen.getByTestId("computer-use-no-overlay-toggle");
    expect(noOverlayToggle.getAttribute("aria-checked")).toBe("false");
    const guardTags = screen.getByTestId("computer-use-guard-tags").textContent;
    expect(guardTags).toContain("Win+L");
    expect(guardTags).toContain("Ctrl+Alt+Delete");
    expect(guardTags).toContain("Alt+F4");
    expect(guardTags).toContain("危险终端键入");
  });

  it("streams CN mirror install progress via Tauri IPC and enables computer_use toolset via PUT on completion", async () => {
    const state: MockBackendState = {
      status: makeStatus({ platform: "win32", installed: false, can_grant: false }),
      config: { approvals: { mode: "smart" } },
      toolsetEnabled: false,
      postSetupStatus: { running: false, status: "idle" },
      grantStatus: { running: false, status: "idle" },
    };
    wireBackend(state);

    let progressHandler: ((payload: ComputerUseInstallProgressPayload) => void) | null = null;
    let resolveInstall!: (result: any) => void;
    let currentDriverInfo = { ...WIN_DRIVER_INFO };

    const installMock = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveInstall = resolve;
        }),
    );

    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      computerUseDriverInfo: vi.fn().mockImplementation(async () => currentDriverInfo),
      computerUseInstallDriver: installMock,
      computerUseUninstallDriver: vi.fn(),
      onComputerUseInstallProgress: vi.fn((cb) => {
        progressHandler = cb;
        return () => {
          progressHandler = null;
        };
      }),
    };

    renderComputerUse();
    const installBtn = await screen.findByTestId("computer-use-install-btn");
    fireEvent.click(installBtn);

    expect(await screen.findByTestId("computer-use-installing-view")).toBeTruthy();
    expect(installMock).toHaveBeenCalledWith({ force: false });

    act(() => {
      progressHandler?.({
        stage: "downloading",
        source: "mirror",
        downloadedBytes: Math.round(17.9 * 1024 * 1024),
        totalBytes: Math.round(30.8 * 1024 * 1024),
        message: "downloading from CN mirror",
      });
    });

    expect(screen.getByTestId("computer-use-progress-detail").textContent).toContain("国内加速镜像");
    expect(screen.getByTestId("computer-use-progress-percent").textContent).toBe("58%");

    act(() => {
      progressHandler?.({
        stage: "verifying",
        source: "mirror",
        downloadedBytes: Math.round(30.8 * 1024 * 1024),
        totalBytes: Math.round(30.8 * 1024 * 1024),
        message: "正在校验 SHA-256",
      });
    });
    expect(screen.getByTestId("computer-use-progress-percent").textContent).toBe("校验中");

    // Flip backend to installed + ready before resolving install.
    state.status = makeStatus({
      platform: "win32",
      installed: true,
      version: "0.52.0",
      ready: true,
      can_grant: false,
      checks: [
        { label: "驱动版本", status: "pass", message: "cua-driver 0.52.0" },
        { label: "屏幕采集", status: "pass", message: "DXGI 采集正常" },
      ],
    });
    currentDriverInfo = { ...WIN_DRIVER_INFO, installedByDesktop: true };

    await act(async () => {
      resolveInstall({
        ok: true,
        binaryPath: WIN_DRIVER_INFO.managedBinaryPath,
        version: "0.52.0",
        source: "mirror",
        sha256Verified: true,
        needsGatewayRestart: false,
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId("computer-use-installed-view")).toBeTruthy();
    });
    expect(screen.getByTestId("computer-use-overview-badge").textContent).toContain("已就绪");
    expect(screen.getByTestId("computer-use-doctor-grid").textContent).toContain("DXGI 采集正常");
    expect(transportMocks.putJSON).toHaveBeenCalledWith(
      "/api/tools/toolsets/computer_use",
      { enabled: true, profile: "default" },
      expect.anything(),
    );
  });

  it("renders macOS missing permissions, triggers grant endpoint, copies tccutil reset command, and persists no_overlay", async () => {
    window.__HERMES_RUNTIME__!.hostPlatform = "darwin";
    window.__HERMES_RUNTIME__!.hostArch = "arm64";
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const state: MockBackendState = {
      status: makeStatus({
        platform: "darwin",
        installed: true,
        version: "0.52.0",
        ready: false,
        can_grant: true,
        accessibility: false,
        screen_recording: false,
        screen_recording_capturable: false,
        checks: [
          { label: "辅助功能", status: "fail", message: "未授予权限" },
          { label: "屏幕录制", status: "fail", message: "未授予权限" },
        ],
      }),
      config: { approvals: { mode: "manual" } },
      toolsetEnabled: true,
      postSetupStatus: { running: false, status: "idle" },
      grantStatus: { running: false, status: "done", exit_code: 0 },
    };
    wireBackend(state);

    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      computerUseDriverInfo: vi.fn().mockResolvedValue(MAC_DRIVER_INFO),
      computerUseInstallDriver: vi.fn(),
      computerUseUninstallDriver: vi.fn(),
      onComputerUseInstallProgress: vi.fn(() => () => {}),
    };

    renderComputerUse();

    expect(await screen.findByTestId("computer-use-mac-perms-card")).toBeTruthy();
    expect(screen.queryByTestId("computer-use-no-grant-note")).toBeNull();
    expect(screen.getByTestId("computer-use-overview-badge").textContent).toContain("需授权");
    expect(screen.getByTestId("computer-use-perm-accessibility").textContent).toContain("未授权");
    expect(screen.getByTestId("computer-use-perm-screen").textContent).toContain("未授权");
    expect(screen.getByTestId("computer-use-approval-badge").textContent).toContain("每次确认");

    // macOS hard-blocked combos + default no_overlay = true
    const guardTags = screen.getByTestId("computer-use-guard-tags").textContent;
    expect(guardTags).toContain("Cmd+Ctrl+Q");
    expect(guardTags).toContain("Cmd+Shift+Q");
    expect(guardTags).toContain("Cmd+Shift+Backspace");
    expect(screen.getByTestId("computer-use-no-overlay-toggle").getAttribute("aria-checked")).toBe("true");

    // Grant permissions triggers POST /api/tools/computer-use/permissions/grant
    fireEvent.click(screen.getByTestId("computer-use-grant-btn"));
    await waitFor(() => {
      expect(transportMocks.postJSON).toHaveBeenCalledWith(
        "/api/tools/computer-use/permissions/grant",
        {},
      );
    });

    // Copy tccutil reset command
    expect(screen.getByTestId("computer-use-tcc-cmd").textContent).toBe(TCC_RESET_COMMAND);
    fireEvent.click(screen.getByTestId("computer-use-copy-tcc-btn"));
    expect(writeText).toHaveBeenCalledWith(TCC_RESET_COMMAND);

    // Toggle no_overlay persists PUT /api/config
    fireEvent.click(screen.getByTestId("computer-use-no-overlay-toggle"));
    await waitFor(() => {
      expect(transportMocks.putJSON).toHaveBeenCalledWith(
        "/api/config",
        { config: { computer_use: { no_overlay: false } } },
        expect.anything(),
      );
    });

    // Navigate to /security
    fireEvent.click(screen.getByTestId("computer-use-goto-security-btn"));
    expect(await screen.findByTestId("loc")).toBeTruthy();
    expect(screen.getByTestId("loc").textContent).toBe("/security");
  });

  it("falls back to Core post-setup in browser/remote mode and enables toolset only after post-setup succeeds", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "web",
      connectionMode: "remote",
      backendReady: true,
      currentProfile: "default",
    };

    const state: MockBackendState = {
      status: makeStatus({ platform: "linux", installed: false, can_grant: false }),
      config: { approvals: { mode: "smart" } },
      toolsetEnabled: false,
      postSetupStatus: {
        running: true,
        status: "running",
        lines: ["Downloading cua-driver...", "Verifying checksum..."],
      },
      grantStatus: { running: false, status: "idle" },
    };
    wireBackend(state);

    renderComputerUse();

    const installBtn = await screen.findByTestId("computer-use-install-btn");
    fireEvent.click(installBtn);

    await waitFor(() => {
      expect(transportMocks.postJSON).toHaveBeenCalledWith(
        "/api/tools/toolsets/computer_use/post-setup",
        { key: "cua_driver", profile: "default" },
        expect.anything(),
      );
    });

    expect(await screen.findByTestId("computer-use-post-setup-log")).toBeTruthy();
    expect(screen.getByTestId("computer-use-post-setup-log").textContent).toContain("Downloading cua-driver...");
    // Must NOT fire PUT /api/tools/toolsets/computer_use concurrently while post-setup is still running.
    expect(transportMocks.putJSON).not.toHaveBeenCalledWith(
      "/api/tools/toolsets/computer_use",
      expect.anything(),
      expect.anything(),
    );

    // Once post-setup finishes with exit_code: 0, toolset is enabled cleanly.
    cleanup();
    transportMocks.putJSON.mockClear();
    state.postSetupStatus = { running: false, exit_code: 0, lines: ["Installed cua-driver"] };
    renderComputerUse();
    fireEvent.click(await screen.findByTestId("computer-use-install-btn"));
    await waitFor(() => {
      expect(transportMocks.putJSON).toHaveBeenCalledWith(
        "/api/tools/toolsets/computer_use",
        { enabled: true, profile: "default" },
        expect.anything(),
      );
    });
  });

  it("treats Tauri attached local mode as non-managed: never invokes managed IPC or shows managed restart/uninstall controls", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "local",
      backendReady: true,
      currentProfile: "default",
      hostPlatform: "win32",
      hostArch: "x64",
    };

    const state: MockBackendState = {
      status: makeStatus({ platform: "win32", installed: false, can_grant: false }),
      config: { approvals: { mode: "smart" } },
      toolsetEnabled: false,
      postSetupStatus: { running: true, status: "running", lines: ["Installing on local backend..."] },
      grantStatus: { running: false, status: "idle" },
    };
    wireBackend(state);

    const driverInfoMock = vi.fn().mockResolvedValue({ ...WIN_DRIVER_INFO, installedByDesktop: true, activeGatewayHasManagedEnv: false });
    const installMock = vi.fn();
    const uninstallMock = vi.fn();
    const restartMock = vi.fn();

    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      computerUseDriverInfo: driverInfoMock,
      computerUseInstallDriver: installMock,
      computerUseUninstallDriver: uninstallMock,
      onComputerUseInstallProgress: vi.fn(() => () => {}),
      restartManagedRuntime: restartMock,
    };

    renderComputerUse();

    const installBtn = await screen.findByTestId("computer-use-install-btn");
    expect(driverInfoMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId("computer-use-restart-notice")).toBeNull();
    expect(screen.queryByTestId("computer-use-uninstall-btn")).toBeNull();

    fireEvent.click(installBtn);
    await waitFor(() => {
      expect(transportMocks.postJSON).toHaveBeenCalledWith(
        "/api/tools/toolsets/computer_use/post-setup",
        { key: "cua_driver", profile: "default" },
        expect.anything(),
      );
    });
    expect(installMock).not.toHaveBeenCalled();
    expect(uninstallMock).not.toHaveBeenCalled();
    expect(restartMock).not.toHaveBeenCalled();
  });

  it("links master toggle and uninstall for desktop-managed driver, and protects external installs from uninstall", async () => {
    const state: MockBackendState = {
      status: makeStatus({
        platform: "win32",
        installed: true,
        version: "0.52.0",
        ready: true,
        can_grant: false,
        checks: [{ label: "驱动版本", status: "pass", message: "0.52.0" }],
      }),
      config: { approvals: { mode: "smart" } },
      toolsetEnabled: true,
      postSetupStatus: { running: false, status: "idle" },
      grantStatus: { running: false, status: "idle" },
    };
    wireBackend(state);

    let currentDriverInfo: ComputerUseDriverInfo = { ...WIN_DRIVER_INFO, installedByDesktop: true };
    const uninstallMock = vi.fn().mockImplementation(async () => {
      currentDriverInfo = { ...WIN_DRIVER_INFO, installedByDesktop: false };
      state.status = makeStatus({ platform: "win32", installed: false, can_grant: false });
      return { ok: true, removed: true };
    });

    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      computerUseDriverInfo: vi.fn().mockImplementation(async () => currentDriverInfo),
      computerUseInstallDriver: vi.fn(),
      computerUseUninstallDriver: uninstallMock,
      onComputerUseInstallProgress: vi.fn(() => () => {}),
    };

    renderComputerUse();

    // Master switch disables toolset without uninstalling
    const masterToggle = await screen.findByTestId("computer-use-master-toggle");
    expect(masterToggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(masterToggle);
    await waitFor(() => {
      expect(transportMocks.putJSON).toHaveBeenCalledWith(
        "/api/tools/toolsets/computer_use",
        { enabled: false, profile: "default" },
        expect.anything(),
      );
    });

    // Re-enable before uninstalling so uninstall turns off toolset too
    state.toolsetEnabled = true;
    const uninstallBtn = screen.getByTestId("computer-use-uninstall-btn");
    fireEvent.click(uninstallBtn);
    await waitFor(() => {
      expect(uninstallMock).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.getByTestId("computer-use-uninstalled-view")).toBeTruthy();
    });

    // External-managed install: hide uninstall button, show honest management note, and NEVER fabricate managedBinaryPath
    cleanup();
    state.status = makeStatus({
      platform: "win32",
      installed: true,
      version: "0.52.0",
      ready: true,
      can_grant: false,
      source: null,
    });
    currentDriverInfo = { ...WIN_DRIVER_INFO, installedByDesktop: false };

    renderComputerUse();
    expect(await screen.findByTestId("computer-use-installed-view")).toBeTruthy();
    expect(screen.queryByTestId("computer-use-uninstall-btn")).toBeNull();
    expect(screen.getByTestId("computer-use-management-note").textContent).toContain("外部环境管理");
    expect(screen.getByText("外部环境 PATH")).toBeTruthy();
    expect(screen.queryByText(WIN_DRIVER_INFO.managedBinaryPath)).toBeNull();
  });

  it("blocks master toggle and auto-enable when needsGatewayRestart is true, and validates RuntimeControlResult.ok on restart", async () => {
    const state: MockBackendState = {
      status: makeStatus({ platform: "win32", installed: false, can_grant: false }),
      config: { approvals: { mode: "smart" } },
      toolsetEnabled: false,
      postSetupStatus: { running: false, status: "idle" },
      grantStatus: { running: false, status: "idle" },
    };
    wireBackend(state);

    let driverInfo: ComputerUseDriverInfo = { ...WIN_DRIVER_INFO, installedByDesktop: false, activeGatewayHasManagedEnv: false };
    let restartResult: { ok: boolean; error?: string } = { ok: false, error: "gateway stop timeout" };
    const restartManagedRuntime = vi.fn().mockImplementation(async () => {
      if (restartResult.ok) {
        driverInfo = { ...WIN_DRIVER_INFO, installedByDesktop: true, activeGatewayHasManagedEnv: true };
        state.status = makeStatus({ platform: "win32", installed: true, version: "0.52.0", ready: true });
      }
      return restartResult;
    });

    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      computerUseDriverInfo: vi.fn().mockImplementation(async () => driverInfo),
      computerUseInstallDriver: vi.fn().mockImplementation(async () => {
        driverInfo = { ...WIN_DRIVER_INFO, installedByDesktop: true, activeGatewayHasManagedEnv: false };
        return {
          ok: true,
          binaryPath: WIN_DRIVER_INFO.managedBinaryPath,
          version: "0.52.0",
          source: "mirror",
          sha256Verified: true,
          needsGatewayRestart: true,
        };
      }),
      computerUseUninstallDriver: vi.fn(),
      onComputerUseInstallProgress: vi.fn(() => () => {}),
      restartManagedRuntime,
    };

    renderComputerUse();
    fireEvent.click(await screen.findByTestId("computer-use-install-btn"));

    const restartNotice = await screen.findByTestId("computer-use-restart-notice");
    expect(restartNotice.textContent).toContain("重启内置内核");
    // Must NOT auto-enable toolset before restart, and master switch must remain disabled.
    expect(transportMocks.putJSON).not.toHaveBeenCalledWith(
      "/api/tools/toolsets/computer_use",
      expect.anything(),
      expect.anything(),
    );
    expect((screen.getByTestId("computer-use-master-toggle") as HTMLButtonElement).disabled).toBe(true);

    // Failed restart (`ok: false`) must report the error and keep the restart banner intact.
    fireEvent.click(screen.getByRole("button", { name: "重启内置内核" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("gateway stop timeout");
    expect(screen.getByTestId("computer-use-restart-notice")).toBeTruthy();

    // Successful restart (`ok: true`) clears the banner and unlocks the master switch.
    restartResult = { ok: true };
    fireEvent.click(screen.getByRole("button", { name: "重启内置内核" }));
    await waitFor(() => {
      expect(screen.queryByTestId("computer-use-restart-notice")).toBeNull();
    });
    expect((screen.getByTestId("computer-use-master-toggle") as HTMLButtonElement).disabled).toBe(false);
  });

  it("handles non-zero grant exit_code, polling isError unlock, and clears stale grant cache on retry", async () => {
    window.__HERMES_RUNTIME__!.hostPlatform = "darwin";
    window.__HERMES_RUNTIME__!.hostArch = "arm64";

    const state: MockBackendState = {
      status: makeStatus({
        platform: "darwin",
        installed: true,
        version: "0.52.0",
        ready: false,
        can_grant: true,
        accessibility: false,
        screen_recording: false,
      }),
      config: { approvals: { mode: "smart" } },
      toolsetEnabled: true,
      postSetupStatus: { running: false },
      grantStatus: {
        running: false,
        exit_code: 2,
        lines: ["Launching CuaDriver...", "cua-driver: permission grant denied"],
      },
    };
    wireBackend(state);

    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      computerUseDriverInfo: vi.fn().mockResolvedValue(MAC_DRIVER_INFO),
      computerUseInstallDriver: vi.fn(),
      computerUseUninstallDriver: vi.fn(),
      onComputerUseInstallProgress: vi.fn(() => () => {}),
    };

    renderComputerUse();

    // Attempt 1: non-zero exit_code without `error` field must show tail line error (not false success).
    const grantBtn = await screen.findByTestId("computer-use-grant-btn");
    fireEvent.click(grantBtn);
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("cua-driver: permission grant denied");
    });
    expect(screen.queryByTestId("computer-use-notice")).toBeNull();

    // Attempt 2: poll request throws (isError) -> clears stale cache, unlocks button, and surfaces error.
    state.grantStatusError = new Error("status endpoint 500");
    fireEvent.click(screen.getByTestId("computer-use-grant-btn"));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("status endpoint 500");
    });
    expect((screen.getByTestId("computer-use-grant-btn") as HTMLButtonElement).disabled).toBe(false);

    // Attempt 3: fresh poll succeeds after removing prior error cache.
    state.grantStatusError = null;
    state.grantStatus = { running: false, exit_code: 0, lines: ["Granted"] };
    fireEvent.click(screen.getByTestId("computer-use-grant-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("computer-use-notice").textContent).toContain("已刷新系统权限状态");
    });
  });

  it("unlocks post-setup install state on polling isError and clears stale post-setup cache on retry", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "web",
      connectionMode: "remote",
      backendReady: true,
      currentProfile: "default",
    };

    const state: MockBackendState = {
      status: makeStatus({ platform: "linux", installed: false, can_grant: false }),
      config: { approvals: { mode: "smart" } },
      toolsetEnabled: false,
      postSetupStatus: { running: false, exit_code: 0 },
      postSetupStatusError: new Error("post-setup poll 503"),
      grantStatus: { running: false },
    };
    wireBackend(state);

    renderComputerUse();

    // Polling error unlocks installing state and surfaces alert.
    fireEvent.click(await screen.findByTestId("computer-use-install-btn"));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("post-setup poll 503");
    });
    expect(await screen.findByTestId("computer-use-uninstalled-view")).toBeTruthy();

    // Retry clears stale cache and completes cleanly.
    state.postSetupStatusError = null;
    state.postSetupStatus = { running: false, exit_code: 0, lines: ["Installed"] };
    fireEvent.click(screen.getByTestId("computer-use-install-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("computer-use-notice").textContent).toContain("驱动安装已完成");
    });
  });

  it("classifies only missing Tauri IPC commands as unsupported and never misclassifies HTTP 404/405 download errors", () => {
    expect(isUnsupportedDesktopIpcError(new Error("Command computer_use_install_driver not found"))).toBe(true);
    expect(isUnsupportedDesktopIpcError(new Error("unknown command: computer_use_driver_info"))).toBe(true);
    expect(isUnsupportedDesktopIpcError({ code: "command_not_found", message: "missing" })).toBe(true);
    expect(isUnsupportedDesktopIpcError(new Error("command computer_use_install_driver not allowed by ACL"))).toBe(true);

    expect(isUnsupportedDesktopIpcError(new Error("HTTP 404 Not Found while downloading cua-driver"))).toBe(false);
    expect(isUnsupportedDesktopIpcError(new Error("HTTP 405 Method Not Allowed from mirror"))).toBe(false);
    expect(isUnsupportedDesktopIpcError({ code: "not_found", message: "release asset not found" })).toBe(false);
    expect(isUnsupportedDesktopIpcError(new Error("unsupported platform architecture"))).toBe(false);
  });

  it("formats pure version numbers with cua-driver prefix while preserving custom backend display names", () => {
    expect(formatVersionTag("0.52.0")).toBe("cua-driver v0.52.0");
    expect(formatVersionTag("v0.52.0")).toBe("cua-driver v0.52.0");
    expect(formatVersionTag("cua-driver 0.52.0")).toBe("cua-driver 0.52.0");
    expect(formatVersionTag("Custom Provider (computer_use.backend: custom)")).toBe(
      "Custom Provider (computer_use.backend: custom)",
    );
  });

  it("promotes macOS permissions card when unauthorized, collapses pass/warn doctor checks, and cleans duplicate copies", async () => {
    window.__HERMES_RUNTIME__!.hostPlatform = "darwin";
    window.__HERMES_RUNTIME__!.hostArch = "arm64";

    const prepareMock = vi.fn().mockResolvedValue({
      ok: true,
      appBundlePath: "/Applications/CuaDriver.app",
      binaryPath: "/Applications/CuaDriver.app/Contents/MacOS/cua-driver",
      inApplicationsDir: true,
      needsGatewayRestart: false,
      migratedFromLegacy: false,
      staleDuplicatesCleaned: true,
    });

    const state: MockBackendState = {
      status: makeStatus({
        platform: "darwin",
        installed: true,
        version: "0.52.0",
        ready: false,
        can_grant: true,
        accessibility: false,
        screen_recording: false,
        screen_recording_capturable: false,
        checks: [
          { label: "home dir", status: "pass", message: "/Users/demo" },
          { label: "app bundle", status: "pass", message: "/Applications/CuaDriver.app" },
          { label: "version", status: "pass", message: "0.52.0" },
          { label: "legacy LaunchAgent", status: "pass", message: "none" },
          { label: "daemon socket", status: "pass", message: "ok" },
          { label: "cdhash", status: "pass", message: "valid" },
          { label: "binary", status: "pass", message: "executable" },
          { label: "app bundle copies", status: "warn", message: "found 2 duplicate copies of CuaDriver.app" },
        ],
      }),
      config: { approvals: { mode: "smart" } },
      toolsetEnabled: true,
      postSetupStatus: { running: false },
      grantStatus: { running: false },
    };
    wireBackend(state);

    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      computerUseDriverInfo: vi.fn().mockResolvedValue({
        ...MAC_DRIVER_INFO,
        appBundlePath: "/Applications/CuaDriver.app",
        inApplicationsDir: true,
        needsApplicationsInstall: false,
      }),
      computerUseInstallDriver: vi.fn(),
      computerUseUninstallDriver: vi.fn(),
      onComputerUseInstallProgress: vi.fn(() => () => {}),
      computerUsePrepareMacosApp: prepareMock,
      computerUseOpenPermissionSettings: vi.fn().mockResolvedValue({ ok: true, target: "accessibility" }),
      computerUseRevealDriverApp: vi.fn().mockResolvedValue({ ok: true, appBundlePath: "/Applications/CuaDriver.app" }),
      computerUseResetMacosPermissions: vi.fn().mockResolvedValue({ ok: true, cleanedDuplicates: true }),
    };

    renderComputerUse();

    const permsCard = await screen.findByTestId("computer-use-mac-perms-card");
    const driverCard = screen.getByTestId("computer-use-driver-card");
    // Permissions card is promoted above the driver card when permissions are missing.
    expect(permsCard.compareDocumentPosition(driverCard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Doctor collapse starts closed when there are only pass/warn checks, showing concise Chinese summary.
    const doctorCollapse = screen.getByTestId("computer-use-doctor-collapse") as HTMLDetailsElement;
    expect(doctorCollapse.open).toBe(false);
    expect(doctorCollapse.textContent).toContain("驱动体检：7 项通过 · 1 项提醒");

    // Duplicate copies warning offers one-click cleanup calling computerUsePrepareMacosApp().
    const cleanBtn = screen.getByTestId("computer-use-clean-duplicates-btn");
    fireEvent.click(cleanBtn);
    await waitFor(() => {
      expect(prepareMock).toHaveBeenCalledTimes(1);
    });

    // When all macOS permissions are granted, original card order is restored (driver card first).
    cleanup();
    state.status = makeStatus({
      platform: "darwin",
      installed: true,
      version: "0.52.0",
      ready: true,
      can_grant: true,
      accessibility: true,
      screen_recording: true,
      screen_recording_capturable: true,
      checks: [
        { label: "binary", status: "pass", message: "ok" },
        { label: "permission rows", status: "fail", message: "stale row" },
      ],
    });
    renderComputerUse();
    const driverCardReady = await screen.findByTestId("computer-use-driver-card");
    const permsCardReady = screen.getByTestId("computer-use-mac-perms-card");
    expect(driverCardReady.compareDocumentPosition(permsCardReady) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Presence of a `fail` check expands doctor details by default.
    expect((screen.getByTestId("computer-use-doctor-collapse") as HTMLDetailsElement).open).toBe(true);
  });

  it("guides legacy macOS migration to /Applications, handles needsGatewayRestart, and falls back to Finder drag on permission error", async () => {
    window.__HERMES_RUNTIME__!.hostPlatform = "darwin";
    window.__HERMES_RUNTIME__!.hostArch = "arm64";

    let currentDriverInfo: ComputerUseDriverInfo = {
      ...MAC_DRIVER_INFO,
      appBundlePath: "/Users/demo/Library/Application Support/hermes/CuaDriver.app",
      inApplicationsDir: false,
      needsApplicationsInstall: true,
    };

    const prepareMock = vi.fn().mockRejectedValueOnce(new Error("EACCES: permission denied writing /Applications/CuaDriver.app"));
    const revealMock = vi.fn().mockResolvedValue({
      ok: true,
      appBundlePath: "/Users/demo/Library/Application Support/hermes/CuaDriver.app",
    });

    const state: MockBackendState = {
      status: makeStatus({
        platform: "darwin",
        installed: true,
        version: "0.52.0",
        ready: false,
        can_grant: true,
        accessibility: false,
        screen_recording: false,
      }),
      config: { approvals: { mode: "smart" } },
      toolsetEnabled: true,
      postSetupStatus: { running: false },
      grantStatus: { running: false },
    };
    wireBackend(state);

    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      computerUseDriverInfo: vi.fn().mockImplementation(async () => currentDriverInfo),
      computerUseInstallDriver: vi.fn(),
      computerUseUninstallDriver: vi.fn(),
      onComputerUseInstallProgress: vi.fn(() => () => {}),
      computerUsePrepareMacosApp: prepareMock,
      computerUseOpenPermissionSettings: vi.fn().mockResolvedValue({ ok: true, target: "accessibility" }),
      computerUseRevealDriverApp: revealMock,
      computerUseResetMacosPermissions: vi.fn().mockResolvedValue({ ok: true, cleanedDuplicates: true }),
      restartManagedRuntime: vi.fn().mockResolvedValue({ ok: true }),
    };

    renderComputerUse();

    const migrateAlert = await screen.findByTestId("computer-use-macos-migrate-alert");
    expect(migrateAlert.textContent).toContain("CuaDriver.app");
    expect(migrateAlert.textContent).toContain("应用程序");

    // Attempt 1: /Applications write permission denied -> tells user to reveal in Finder & drag.
    fireEvent.click(screen.getByTestId("computer-use-migrate-app-btn"));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("在访达中定位 Cua Driver");
    });

    // Clicking Finder reveal invokes computerUseRevealDriverApp().
    fireEvent.click(screen.getByTestId("computer-use-reveal-driver-btn"));
    await waitFor(() => {
      expect(revealMock).toHaveBeenCalledTimes(1);
    });

    // Attempt 2: migration succeeds with needsGatewayRestart: true -> shows restart banner.
    prepareMock.mockImplementationOnce(async () => {
      currentDriverInfo = {
        ...MAC_DRIVER_INFO,
        appBundlePath: "/Applications/CuaDriver.app",
        inApplicationsDir: true,
        needsApplicationsInstall: false,
      };
      return {
        ok: true,
        appBundlePath: "/Applications/CuaDriver.app",
        binaryPath: "/Applications/CuaDriver.app/Contents/MacOS/cua-driver",
        inApplicationsDir: true,
        needsGatewayRestart: true,
        migratedFromLegacy: true,
        staleDuplicatesCleaned: true,
      };
    });

    fireEvent.click(screen.getByTestId("computer-use-migrate-app-btn"));
    expect(await screen.findByTestId("computer-use-restart-notice")).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByTestId("computer-use-macos-migrate-alert")).toBeNull();
    });
  });

  it("pre-migrates before opening permission settings, supports Finder reveal and one-click permission reset", async () => {
    window.__HERMES_RUNTIME__!.hostPlatform = "darwin";
    window.__HERMES_RUNTIME__!.hostArch = "arm64";

    const callOrder: string[] = [];
    let currentDriverInfo: ComputerUseDriverInfo = {
      ...MAC_DRIVER_INFO,
      appBundlePath: "/Users/demo/Library/Application Support/hermes/CuaDriver.app",
      inApplicationsDir: false,
      needsApplicationsInstall: true,
    };

    const prepareMock = vi.fn().mockImplementation(async () => {
      callOrder.push("prepare");
      currentDriverInfo = {
        ...MAC_DRIVER_INFO,
        appBundlePath: "/Applications/CuaDriver.app",
        inApplicationsDir: true,
        needsApplicationsInstall: false,
      };
      return {
        ok: true,
        appBundlePath: "/Applications/CuaDriver.app",
        binaryPath: "/Applications/CuaDriver.app/Contents/MacOS/cua-driver",
        inApplicationsDir: true,
        needsGatewayRestart: false,
        migratedFromLegacy: true,
        staleDuplicatesCleaned: true,
      };
    });
    const openSettingsMock = vi.fn().mockImplementation(async (input: { target: string }) => {
      callOrder.push(`open:${input.target}`);
      return { ok: true, target: input.target };
    });
    const resetPermsMock = vi.fn().mockResolvedValue({ ok: true, cleanedDuplicates: true });

    const state: MockBackendState = {
      status: makeStatus({
        platform: "darwin",
        installed: true,
        version: "0.52.0",
        ready: false,
        can_grant: true,
        accessibility: false,
        screen_recording: false,
        screen_recording_capturable: false,
      }),
      config: { approvals: { mode: "smart" } },
      toolsetEnabled: true,
      postSetupStatus: { running: false },
      grantStatus: { running: false },
    };
    wireBackend(state);

    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      computerUseDriverInfo: vi.fn().mockImplementation(async () => currentDriverInfo),
      computerUseInstallDriver: vi.fn(),
      computerUseUninstallDriver: vi.fn(),
      onComputerUseInstallProgress: vi.fn(() => () => {}),
      computerUsePrepareMacosApp: prepareMock,
      computerUseOpenPermissionSettings: openSettingsMock,
      computerUseRevealDriverApp: vi.fn().mockResolvedValue({ ok: true, appBundlePath: "/Applications/CuaDriver.app" }),
      computerUseResetMacosPermissions: resetPermsMock,
    };

    renderComputerUse();

    // Clicking Step 1 while needsApplicationsInstall is true prepares app first, then opens accessibility settings.
    fireEvent.click(await screen.findByTestId("computer-use-open-accessibility-btn"));
    await waitFor(() => {
      expect(callOrder).toEqual(["prepare", "open:accessibility"]);
    });

    // Clicking Step 2 opens screen_recording settings directly.
    fireEvent.click(screen.getByTestId("computer-use-open-screen-recording-btn"));
    await waitFor(() => {
      expect(openSettingsMock).toHaveBeenCalledWith({ target: "screen_recording" });
    });

    // One-click permission reset triggers IPC and displays Chinese confirmation notice.
    fireEvent.click(screen.getByTestId("computer-use-reset-perms-btn"));
    await waitFor(() => {
      expect(resetPermsMock).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId("computer-use-notice").textContent).toContain("已重置系统权限记录，请重新开启上方两项权限");
  });

  it("auto-refreshes permissions on window focus (throttled) and stops post-click polling once granted", async () => {
    window.__HERMES_RUNTIME__!.hostPlatform = "darwin";
    window.__HERMES_RUNTIME__!.hostArch = "arm64";

    const state: MockBackendState = {
      status: makeStatus({
        platform: "darwin",
        installed: true,
        version: "0.52.0",
        ready: false,
        can_grant: true,
        accessibility: false,
        screen_recording: false,
        screen_recording_capturable: false,
      }),
      config: { approvals: { mode: "smart" } },
      toolsetEnabled: true,
      postSetupStatus: { running: false },
      grantStatus: { running: false },
    };
    wireBackend(state);

    let statusFetchCount = 0;
    const origFetch = transportMocks.fetchJSON.getMockImplementation()!;
    transportMocks.fetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/tools/computer-use/status")) {
        statusFetchCount += 1;
      }
      return origFetch(path);
    });

    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      computerUseDriverInfo: vi.fn().mockResolvedValue({
        ...MAC_DRIVER_INFO,
        appBundlePath: "/Applications/CuaDriver.app",
        inApplicationsDir: true,
        needsApplicationsInstall: false,
      }),
      computerUseInstallDriver: vi.fn(),
      computerUseUninstallDriver: vi.fn(),
      onComputerUseInstallProgress: vi.fn(() => () => {}),
      computerUseOpenPermissionSettings: vi.fn().mockResolvedValue({ ok: true, target: "accessibility" }),
      computerUseRevealDriverApp: vi.fn().mockResolvedValue({ ok: true, appBundlePath: "/Applications/CuaDriver.app" }),
      computerUseResetMacosPermissions: vi.fn().mockResolvedValue({ ok: true, cleanedDuplicates: true }),
    };

    renderComputerUse();
    await screen.findByTestId("computer-use-open-accessibility-btn");

    const baseCount = statusFetchCount;
    vi.useFakeTimers();
    try {
      // First focus triggers refetch; immediate second focus within 1.2s is throttled.
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
        window.dispatchEvent(new Event("focus"));
        await Promise.resolve();
      });
      expect(statusFetchCount).toBe(baseCount + 1);

      // After throttle window passes, focus triggers refetch again.
      await act(async () => {
        vi.advanceTimersByTime(1_300);
        window.dispatchEvent(new Event("focus"));
        await Promise.resolve();
      });
      expect(statusFetchCount).toBe(baseCount + 2);

      // Clicking "打开辅助功能设置" starts 2.5s background polling.
      await act(async () => {
        fireEvent.click(screen.getByTestId("computer-use-open-accessibility-btn"));
        await Promise.resolve();
      });

      const beforePoll = statusFetchCount;
      // Grant permissions before the first poll fires -> poll updates UI and stops polling.
      state.status = makeStatus({
        platform: "darwin",
        installed: true,
        version: "0.52.0",
        ready: true,
        can_grant: true,
        accessibility: true,
        screen_recording: true,
        screen_recording_capturable: true,
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_600);
      });
      expect(statusFetchCount).toBeGreaterThan(beforePoll);
      expect(screen.getByTestId("computer-use-perm-accessibility").textContent).toContain("已授予");
      expect(screen.getByTestId("computer-use-perm-screen").textContent).toContain("已授予");

      // Once all permissions are granted, further intervals and focus events stop refetching.
      const settledCount = statusFetchCount;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
        window.dispatchEvent(new Event("focus"));
        await Promise.resolve();
      });
      expect(statusFetchCount).toBe(settledCount);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gracefully degrades when older desktop shell lacks H308 IPC commands and keeps Windows/Linux regression-free", async () => {
    window.__HERMES_RUNTIME__!.hostPlatform = "darwin";
    window.__HERMES_RUNTIME__!.hostArch = "arm64";

    const state: MockBackendState = {
      status: makeStatus({
        platform: "darwin",
        installed: true,
        version: "0.52.0",
        ready: false,
        can_grant: true,
        accessibility: false,
        screen_recording: false,
      }),
      config: { approvals: { mode: "smart" } },
      toolsetEnabled: true,
      postSetupStatus: { running: false },
      grantStatus: { running: false, exit_code: 0 },
    };
    wireBackend(state);

    // Older desktop shell: rejects new IPC command with Command not found, omits optional methods.
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      computerUseDriverInfo: vi.fn().mockResolvedValue(MAC_DRIVER_INFO),
      computerUseInstallDriver: vi.fn(),
      computerUseUninstallDriver: vi.fn(),
      onComputerUseInstallProgress: vi.fn(() => () => {}),
      computerUseOpenPermissionSettings: vi
        .fn()
        .mockRejectedValue(new Error("Command computer_use_open_permission_settings not found")),
    };

    renderComputerUse();

    // Clicking Step 1 gracefully falls back to POST /api/tools/computer-use/permissions/grant.
    fireEvent.click(await screen.findByTestId("computer-use-open-accessibility-btn"));
    await waitFor(() => {
      expect(transportMocks.postJSON).toHaveBeenCalledWith(
        "/api/tools/computer-use/permissions/grant",
        {},
      );
    });
    // Missing optional IPC methods hide native-only buttons cleanly while preserving terminal tccutil fallback.
    expect(screen.queryByTestId("computer-use-reveal-driver-btn")).toBeNull();
    expect(screen.queryByTestId("computer-use-reset-perms-btn")).toBeNull();
    expect(screen.getByTestId("computer-use-tcc-cmd").textContent).toBe(TCC_RESET_COMMAND);

    // Linux zero regression: no macOS permissions/migration/Finder/reset controls appear.
    cleanup();
    window.__HERMES_RUNTIME__!.hostPlatform = "linux";
    window.__HERMES_RUNTIME__!.hostArch = "x64";
    state.status = makeStatus({
      platform: "linux",
      installed: true,
      version: "0.52.0",
      ready: true,
      can_grant: false,
      checks: [{ label: "x11", status: "pass", message: "ok" }],
    });
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      computerUseDriverInfo: vi.fn().mockResolvedValue({
        ...WIN_DRIVER_INFO,
        platform: "linux",
        installedByDesktop: true,
      }),
      computerUseInstallDriver: vi.fn(),
      computerUseUninstallDriver: vi.fn(),
      onComputerUseInstallProgress: vi.fn(() => () => {}),
    };

    renderComputerUse();
    expect(await screen.findByTestId("computer-use-installed-view")).toBeTruthy();
    expect(screen.getByTestId("computer-use-no-grant-note").textContent).toContain("当前系统无需额外系统授权");
    expect(screen.queryByTestId("computer-use-mac-perms-card")).toBeNull();
    expect(screen.queryByTestId("computer-use-macos-migrate-alert")).toBeNull();
    expect(screen.queryByTestId("computer-use-reveal-driver-btn")).toBeNull();
    expect(screen.queryByTestId("computer-use-reset-perms-btn")).toBeNull();
  });

  it("truncates auto-grant and skips polling when pre-migration returns needsGatewayRestart: true (P1-1)", async () => {
    window.__HERMES_RUNTIME__!.hostPlatform = "darwin";
    window.__HERMES_RUNTIME__!.hostArch = "arm64";

    let currentDriverInfo: ComputerUseDriverInfo = {
      ...MAC_DRIVER_INFO,
      appBundlePath: "/Users/demo/Library/Application Support/hermes/CuaDriver.app",
      inApplicationsDir: false,
      needsApplicationsInstall: true,
    };
    const state: MockBackendState = {
      status: makeStatus({
        platform: "darwin",
        installed: true,
        version: "0.52.0",
        ready: false,
        can_grant: true,
        accessibility: false,
        screen_recording: false,
      }),
      config: { approvals: { mode: "smart" } },
      toolsetEnabled: true,
      postSetupStatus: { running: false },
      grantStatus: { running: false },
    };
    wireBackend(state);

    let statusFetchCount = 0;
    const origFetch = transportMocks.fetchJSON.getMockImplementation()!;
    transportMocks.fetchJSON.mockImplementation(async (path: string, opts?: any) => {
      if (path.startsWith("/api/tools/computer-use/status")) statusFetchCount += 1;
      return origFetch(path, opts);
    });

    const prepareMock = vi.fn().mockImplementation(async () => {
      currentDriverInfo = {
        ...MAC_DRIVER_INFO,
        appBundlePath: "/Applications/CuaDriver.app",
        inApplicationsDir: true,
        needsApplicationsInstall: false,
      };
      return {
        ok: true,
        appBundlePath: "/Applications/CuaDriver.app",
        binaryPath: "/Applications/CuaDriver.app/Contents/MacOS/cua-driver",
        inApplicationsDir: true,
        needsGatewayRestart: true,
        migratedFromLegacy: true,
        staleDuplicatesCleaned: true,
      };
    });
    const openSettingsMock = vi.fn().mockResolvedValue({ ok: true, target: "accessibility" });

    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      computerUseDriverInfo: vi.fn().mockImplementation(async () => currentDriverInfo),
      computerUseInstallDriver: vi.fn(),
      computerUseUninstallDriver: vi.fn(),
      onComputerUseInstallProgress: vi.fn(() => () => {}),
      computerUsePrepareMacosApp: prepareMock,
      computerUseOpenPermissionSettings: openSettingsMock,
      computerUseRevealDriverApp: vi.fn().mockResolvedValue({ ok: true, appBundlePath: "/Applications/CuaDriver.app" }),
      computerUseResetMacosPermissions: vi.fn().mockResolvedValue({ ok: true, cleanedDuplicates: true }),
      restartManagedRuntime: vi.fn().mockResolvedValue({ ok: true }),
    };

    // Case 1: clicking "自动引导授权" with needsGatewayRestart: true aborts before POST /permissions/grant.
    renderComputerUse();
    await screen.findByTestId("computer-use-macos-migrate-alert");
    fireEvent.click(screen.getByTestId("computer-use-grant-btn"));

    await waitFor(() => {
      expect(screen.getByTestId("computer-use-restart-notice")).toBeTruthy();
    });
    expect(transportMocks.postJSON).not.toHaveBeenCalledWith(
      "/api/tools/computer-use/permissions/grant",
      expect.anything(),
    );
    expect(screen.getByTestId("computer-use-notice").textContent).toContain("重启内置内核");

    // Case 2: clicking "打开辅助功能设置" with needsGatewayRestart: true opens settings, shows restart notice, and does NOT poll.
    cleanup();
    currentDriverInfo = {
      ...MAC_DRIVER_INFO,
      appBundlePath: "/Users/demo/Library/Application Support/hermes/CuaDriver.app",
      inApplicationsDir: false,
      needsApplicationsInstall: true,
    };
    renderComputerUse();
    await screen.findByTestId("computer-use-macos-migrate-alert");

    vi.useFakeTimers();
    try {
      await act(async () => {
        fireEvent.click(screen.getByTestId("computer-use-open-accessibility-btn"));
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(openSettingsMock).toHaveBeenCalledWith({ target: "accessibility" });
      expect(screen.getByTestId("computer-use-notice").textContent).toContain("重启内置内核");
      expect(screen.getByTestId("computer-use-restart-notice")).toBeTruthy();

      const afterOpenCount = statusFetchCount;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(8_000);
      });
      expect(statusFetchCount).toBe(afterOpenCount);
    } finally {
      vi.useRealTimers();
    }
  });

  it("aborts follow-up actions when pre-migration fails, matches H308-rust 无法写入 wording, and refreshes driverInfo on focus (P1-2/P2-1/P2-2)", async () => {
    window.__HERMES_RUNTIME__!.hostPlatform = "darwin";
    window.__HERMES_RUNTIME__!.hostArch = "arm64";

    let currentDriverInfo: ComputerUseDriverInfo = {
      ...MAC_DRIVER_INFO,
      appBundlePath: "/Users/demo/Library/Application Support/hermes/CuaDriver.app",
      inApplicationsDir: false,
      needsApplicationsInstall: true,
    };
    const state: MockBackendState = {
      status: makeStatus({
        platform: "darwin",
        installed: true,
        version: "0.52.0",
        ready: false,
        can_grant: true,
        accessibility: false,
        screen_recording: false,
      }),
      config: { approvals: { mode: "smart" } },
      toolsetEnabled: true,
      postSetupStatus: { running: false },
      grantStatus: { running: false },
    };
    wireBackend(state);

    const prepareMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("无法写入「应用程序」目录，请手动拖入"))
      .mockResolvedValueOnce({
        ok: false,
        appBundlePath: "",
        binaryPath: "",
        inApplicationsDir: false,
        needsGatewayRestart: false,
        migratedFromLegacy: false,
        staleDuplicatesCleaned: false,
      });
    const openSettingsMock = vi.fn().mockResolvedValue({ ok: true, target: "accessibility" });
    const driverInfoMock = vi.fn().mockImplementation(async () => currentDriverInfo);

    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      computerUseDriverInfo: driverInfoMock,
      computerUseInstallDriver: vi.fn(),
      computerUseUninstallDriver: vi.fn(),
      onComputerUseInstallProgress: vi.fn(() => () => {}),
      computerUsePrepareMacosApp: prepareMock,
      computerUseOpenPermissionSettings: openSettingsMock,
      computerUseRevealDriverApp: vi.fn().mockResolvedValue({ ok: true, appBundlePath: "/Users/demo/Library/Application Support/hermes/CuaDriver.app" }),
    };

    renderComputerUse();
    await screen.findByTestId("computer-use-macos-migrate-alert");

    // Pre-migration rejects with H308-rust "无法写入" -> surfaces Finder drag error and MUST NOT open System Settings.
    fireEvent.click(screen.getByTestId("computer-use-open-accessibility-btn"));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("在访达中定位 Cua Driver");
    });
    expect(openSettingsMock).not.toHaveBeenCalled();

    // Pre-migration returns { ok: false } -> auto-grant MUST abort without calling /permissions/grant.
    fireEvent.click(screen.getByTestId("computer-use-grant-btn"));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("迁移 CuaDriver.app 到「应用程序」目录失败");
    });
    expect(transportMocks.postJSON).not.toHaveBeenCalledWith(
      "/api/tools/computer-use/permissions/grant",
      expect.anything(),
    );

    // P2-2: user manually drags CuaDriver.app into /Applications and focuses back -> driverInfo refetches and clears migration banner.
    currentDriverInfo = {
      ...MAC_DRIVER_INFO,
      appBundlePath: "/Applications/CuaDriver.app",
      inApplicationsDir: true,
      needsApplicationsInstall: false,
    };
    const infoCallsBefore = driverInfoMock.mock.calls.length;
    fireEvent(window, new Event("focus"));
    await waitFor(() => {
      expect(driverInfoMock.mock.calls.length).toBeGreaterThan(infoCallsBefore);
      expect(screen.queryByTestId("computer-use-macos-migrate-alert")).toBeNull();
    });
  });

  it("uses cancelRefetch: false on focus and 2.5s polling so slow Core checks are never self-cancelled (P1-3)", async () => {
    window.__HERMES_RUNTIME__!.hostPlatform = "darwin";
    window.__HERMES_RUNTIME__!.hostArch = "arm64";

    const state: MockBackendState = {
      status: makeStatus({
        platform: "darwin",
        installed: true,
        version: "0.52.0",
        ready: false,
        can_grant: true,
        accessibility: false,
        screen_recording: false,
      }),
      config: { approvals: { mode: "smart" } },
      toolsetEnabled: true,
      postSetupStatus: { running: false },
      grantStatus: { running: false },
    };
    wireBackend(state);

    let holdNextStatus = false;
    let heldSignal: AbortSignal | undefined;
    let resolveHeldStatus: (() => void) | null = null;
    let statusCalls = 0;
    const origFetch = transportMocks.fetchJSON.getMockImplementation()!;
    transportMocks.fetchJSON.mockImplementation(async (path: string, opts?: { signal?: AbortSignal }) => {
      if (path.startsWith("/api/tools/computer-use/status")) {
        statusCalls += 1;
        if (holdNextStatus) {
          holdNextStatus = false;
          heldSignal = opts?.signal;
          return new Promise((resolve) => {
            resolveHeldStatus = () => resolve(state.status);
          });
        }
      }
      return origFetch(path, opts);
    });

    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      computerUseDriverInfo: vi.fn().mockResolvedValue({
        ...MAC_DRIVER_INFO,
        appBundlePath: "/Applications/CuaDriver.app",
        inApplicationsDir: true,
        needsApplicationsInstall: false,
      }),
      computerUseInstallDriver: vi.fn(),
      computerUseUninstallDriver: vi.fn(),
      onComputerUseInstallProgress: vi.fn(() => () => {}),
      computerUseOpenPermissionSettings: vi.fn().mockResolvedValue({ ok: true, target: "accessibility" }),
    };

    renderComputerUse();
    await screen.findByTestId("computer-use-open-accessibility-btn");

    vi.useFakeTimers();
    try {
      await act(async () => {
        fireEvent.click(screen.getByTestId("computer-use-open-accessibility-btn"));
        await Promise.resolve();
      });

      // Hold the first 2.5s poll in flight (simulating a >2.5s slow Core status probe).
      holdNextStatus = true;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_500);
      });
      expect(resolveHeldStatus).toBeTruthy();
      const countWhileHeld = statusCalls;

      // Trigger both a window focus and another 2.5s poll tick while still in flight:
      // neither may abort the in-flight request or stack a second overlapping probe.
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
        await vi.advanceTimersByTimeAsync(2_600);
      });
      expect(heldSignal?.aborted).toBe(false);
      expect(statusCalls).toBe(countWhileHeld);

      await act(async () => {
        resolveHeldStatus?.();
        await Promise.resolve();
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
