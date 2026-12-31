// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfigInspectResult } from "@hermes/protocol";
import {
  clearPeColdStartContext,
  setPeColdStartContext,
} from "@/lib/pe-rescue-bridge";
import { PeRescueHome } from "./pe-rescue-home";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const validConfigResult: ConfigInspectResult = {
  configExists: true,
  configValid: true,
  configLineCount: 18,
  errorLine: null,
  errorColumn: null,
  errorMessage: null,
  errorContext: [],
  envExists: true,
  envValid: true,
  envProblems: [],
  envNulKeyCount: 0,
};

const brokenConfigResult: ConfigInspectResult = {
  configExists: true,
  configValid: false,
  configLineCount: 42,
  errorLine: 42,
  errorColumn: 6,
  errorMessage: "第 42 行第 6 列语法错误",
  errorContext: [
    { lineNumber: 41, text: "api_key: ***", isErrorLine: false },
    { lineNumber: 42, text: "bad: ]", isErrorLine: true },
  ],
  envExists: true,
  envValid: true,
  envProblems: [],
  envNulKeyCount: 0,
};

const baseRuntimeInfo = {
  mode: "managed",
  packaged: true,
  platform: "darwin",
  arch: "arm64",
  runtimeRoot: "/Users/demo/.hermes-runtime",
  currentRecordPath: "/Users/demo/.hermes-runtime/current.json",
  versionsDir: "/Users/demo/.hermes-runtime/versions",
  downloadsDir: "/Users/demo/.hermes-runtime/downloads",
  gatewayRuntimeDir: "/Users/demo/.hermes-runtime/gateway",
  updatesConfigured: true,
  current: {
    schemaVersion: 1,
    runtimeVersion: "1.2.4",
    kernelVersion: "1.2.4",
    runtimeFlavor: "cn",
    runtimeRevision: 1,
    platform: "darwin",
    arch: "arm64",
    path: "/Users/demo/.hermes-runtime/versions/1.2.4",
    executablePath: "/Users/demo/.hermes-runtime/versions/1.2.4/hermes",
    source: "online",
    installedAt: "2026-12-30T04:00:00Z",
    previousRuntimeVersion: "1.2.3",
  },
  lastGood: {
    schemaVersion: 1,
    runtimeVersion: "1.2.3",
    kernelVersion: "1.2.3",
    runtimeFlavor: "cn",
    runtimeRevision: 1,
    platform: "darwin",
    arch: "arm64",
    promotedAt: "2026-12-29T04:00:00Z",
  },
  badVersions: [
    {
      runtimeVersion: "1.2.4",
      quarantinedAt: "2026-12-31T04:30:00Z",
      reason: "crash-loop auto-rollback",
    },
  ],
  supervisorPaused: false,
  autoRestartCount: 2,
  lastExitCode: 0,
  lastError: "12:24:08 [ERROR] gateway exited at 127.0.0.1:7890 TypeError",
  process: {
    apiBaseUrl: "",
    gatewayUrl: "",
    hermesHome: "/Users/demo/.hermes",
    hermesHomeBase: "/Users/demo/.hermes",
    currentProfile: "default",
    ownsProcess: false,
    commandArgs: [],
    sessionTokenPresent: false,
    gatewayWsRelayActive: false,
  },
};

function setupDesktop(overrides?: {
  config?: ConfigInspectResult;
  runtimeInfo?: typeof baseRuntimeInfo;
  proxyMode?: "manual" | "direct" | "system";
  recoveryReason?: "managed-backend-unreachable" | "managed-runtime-offline";
  useOfflineSoftwareRollback?: boolean;
  rollbackMarksReady?: boolean;
}) {
  const config = overrides?.config ?? validConfigResult;
  const runtimeInfo = overrides?.runtimeInfo ?? baseRuntimeInfo;
  const recoveryReason = overrides?.recoveryReason ?? "managed-backend-unreachable";
  const rollbackMarksReady = overrides?.rollbackMarksReady ?? true;
  const proxyStatus = {
    config: {
      schemaVersion: 1 as const,
      mode: overrides?.proxyMode ?? ("manual" as const),
      manual: { scheme: "http" as const, host: "127.0.0.1", port: 7890, credentialRef: null },
      bypass: [],
    },
    savedVersion: 1,
    desktopVersion: 1,
    system: { source: "none" as const, configured: false, scheme: null, pacOrComplex: false },
    conflicts: [],
    managed: true,
    gatewayRunning: false,
    gatewayVersion: null,
    gatewayRestartRequired: false,
    gatewayError: null,
    excludedTransports: [],
  };

  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });

  vi.stubGlobal("__TAURI_INTERNALS__", {});
  const runtimeState = {
    platform: "tauri" as const,
    connectionMode: "managed" as const,
    backendReady: false,
    backendRecoveryReason: recoveryReason,
    backendRecoveryDetail: "TypeError: 托管网关提前退出 退出码 0 config.yaml 127.0.0.1:7890",
  };
  vi.stubGlobal("__HERMES_RUNTIME__", runtimeState);

  const refreshGatewayUrl = vi.fn(async () => {
    if (rollbackMarksReady) {
      runtimeState.backendReady = true;
      (runtimeState as Record<string, unknown>).apiBaseUrl = "http://127.0.0.1:9120";
      (runtimeState as Record<string, unknown>).gatewayUrl = "ws://127.0.0.1:9120/api/ws";
      (runtimeState as Record<string, unknown>).sessionToken = "fresh-token";
      (runtimeState as Record<string, unknown>).backendRecoveryReason = undefined;
    }
    return { gatewayUrl: "ws://127.0.0.1:9120/api/ws", sessionToken: "fresh-token" };
  });

  const rollbackRuntime = vi.fn(async () => ({ ok: true }));
  const softwareUpdateRollback = vi.fn(async () => ({ phase: "completed" as const }));

  const desktop = {
    windowType: "tauri" as const,
    getRuntimeInfo: vi.fn(async () => runtimeInfo),
    startManagedRuntime: vi.fn(async () => ({ ok: true, backendReady: true })),
    rollbackRuntime: overrides?.useOfflineSoftwareRollback ? undefined : rollbackRuntime,
    softwareUpdateRollback: overrides?.useOfflineSoftwareRollback ? softwareUpdateRollback : undefined,
    reinstallManagedRuntime: vi.fn(async () => ({ ok: true, backendReady: true })),
    refreshGatewayUrl,
    openWorkspacePath: vi.fn(async () => ({ ok: true })),
    exportDebugBundle: vi.fn(async () => ({
      ok: true,
      zipPath: "/Users/demo/Downloads/diag.zip",
      directoryPath: "/Users/demo/Downloads",
      sizeBytes: 1024,
      includedFiles: 4,
      warnings: [],
    })),
    proxyGetStatus: vi.fn(async () => proxyStatus),
    proxyTestDraft: vi.fn(async () => ({
      target: "duckduckgo",
      status: "proxy_unreachable",
      elapsedMs: 120,
      route: "proxy",
    })),
    proxySaveConfig: vi.fn(async () => ({
      ...proxyStatus,
      config: { ...proxyStatus.config, mode: "direct" as const },
    })),
    prepareFeedbackPreview: vi.fn(),
  };
  vi.stubGlobal("hermesDesktop", desktop);

  invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    if (command === "inspect_config_yaml") return config;
    if (command === "reset_config_yaml_with_backup") {
      return {
        ok: true,
        backupFileName: "config.yaml.bak.20261231-1230",
        backupPath: "/Users/demo/.hermes/config.yaml.bak.20261231-1230",
        configPath: "/Users/demo/.hermes/config.yaml",
        preservedItems: ["state.db", "memory", "skills", ".env", "profiles"],
      };
    }
    if (command === "build_external_ai_rescue_prompt") {
      const mode = (args?.input as { mode?: string } | undefined)?.mode ?? "local_agent";
      return {
        mode,
        prompt: mode === "redacted_share" ? "# 全脱敏排查说明 <HOME>" : "# 本机排查说明 /Users/demo/.hermes",
        charCount: 28,
        pathsPreserved: mode === "local_agent",
        logLinesIncluded: 12,
        configHasError: !config.configValid,
      };
    }
    if (command === "read_offline_log_tail") {
      return {
        ok: true,
        source: "gateway",
        fileName: "gateway.log",
        displayPath: "<HOME>/.hermes/logs/gateway.log",
        lineCount: 2,
        truncated: false,
        content: "12:24:08 [WARN] local proxy refused\n12:24:09 [ERROR] startup preflight exited",
        updatedAt: "2026-12-31T04:30:00Z",
      };
    }
    if (command === "runtime_clear_quarantined_version") return null;
    if (command === "runtime_info") return runtimeInfo;
    throw new Error(`Unexpected command: ${command}`);
  });

  return { desktop, writeText };
}

beforeEach(() => {
  setPeColdStartContext({
    summary: "托管网关退出",
    stage: "waiting-gateway",
  });
});

afterEach(() => {
  cleanup();
  invoke.mockReset();
  clearPeColdStartContext();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("V2 PE rescue home", () => {
  it("renders a calm consumer first screen with zero technical jargon leakage", async () => {
    setupDesktop();

    render(
      <MemoryRouter>
        <PeRescueHome />
      </MemoryRouter>,
    );

    await waitFor(() => expect(invoke).toHaveBeenCalledWith("inspect_config_yaml", {}));

    expect(screen.getByRole("heading", { name: "Hermes 暂时没能打开" })).toBeTruthy();
    expect(screen.getByText(/聊天记录、记忆和设置都安全留在电脑上/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "自动修复并重新打开" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "直接重试" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "复制排查说明给 AI" })).toBeTruthy();
    expect(screen.getByLabelText(/同时隐藏文件夹路径/)).toBeTruthy();

    // First screen must NOT leak exit codes, raw config names, logs, IPs, or stack traces.
    const text = document.body.textContent ?? "";
    for (const forbidden of ["退出码", "config.yaml", ".env", "127.0.0.1:7890", "TypeError", "12:24:08", "/Users/demo"]) {
      expect(text).not.toContain(forbidden);
    }
    // Advanced log tail must NOT be fetched until expanded.
    expect(invoke).not.toHaveBeenCalledWith("read_offline_log_tail", expect.anything());
  });

  it("copies local_agent or redacted_share AI prompt based on the hide-paths checkbox", async () => {
    const { writeText } = setupDesktop();

    render(
      <MemoryRouter>
        <PeRescueHome />
      </MemoryRouter>,
    );

    await waitFor(() => expect(invoke).toHaveBeenCalledWith("inspect_config_yaml", {}));

    // Unchecked -> local_agent (backend cold-start must NOT pass frontendError, P1-1)
    fireEvent.click(screen.getByRole("button", { name: "复制排查说明给 AI" }));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("build_external_ai_rescue_prompt", {
        input: { mode: "local_agent" },
      });
    });
    expect(await screen.findByText(/已复制排查说明/)).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith("# 本机排查说明 /Users/demo/.hermes");

    // Checked -> redacted_share
    fireEvent.click(screen.getByLabelText(/同时隐藏文件夹路径/));
    fireEvent.click(screen.getByRole("button", { name: /复制排查说明给 AI|已复制/ }));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("build_external_ai_rescue_prompt", {
        input: { mode: "redacted_share" },
      });
    });
    await waitFor(() => {
      expect(writeText).toHaveBeenLastCalledWith("# 全脱敏排查说明 <HOME>");
    });
  });

  it("shows targeted plain-language config fix card only when config is invalid and resets with backup", async () => {
    const { desktop } = setupDesktop({ config: brokenConfigResult });

    render(
      <MemoryRouter>
        <PeRescueHome />
      </MemoryRouter>,
    );

    expect(await screen.findByRole("heading", { name: /发现设置文件有误/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "一键修复并重启" })).toBeTruthy();

    // Raw config error lines stay collapsed on initial render.
    expect(document.body.textContent).not.toContain("bad: ]");
    expect(document.body.textContent).not.toContain("第 42 行");

    // Expanding raw details shows the redacted syntax error lines.
    fireEvent.click(screen.getByRole("button", { name: "查看原始错误详情" }));
    expect(screen.getByText(/第 42 行第 6 列语法错误/)).toBeTruthy();
    expect(screen.getByText(/bad: \]/)).toBeTruthy();

    // Clicking one-click fix invokes reset_config_yaml_with_backup then restarts managed runtime.
    fireEvent.click(screen.getByRole("button", { name: "一键修复并重启" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("reset_config_yaml_with_backup", {}));
    await waitFor(() => expect(desktop.startManagedRuntime).toHaveBeenCalledOnce());
  });

  it("loads offline log tail and clears quarantined version inside the collapsible advanced drawer", async () => {
    const { desktop } = setupDesktop();

    render(
      <MemoryRouter>
        <PeRescueHome />
      </MemoryRouter>,
    );

    await waitFor(() => expect(invoke).toHaveBeenCalledWith("inspect_config_yaml", {}));
    expect(screen.queryByRole("button", { name: "解除版本隔离" })).toBeNull();

    // Expand bottom advanced tools.
    fireEvent.click(screen.getByRole("button", { name: "查看技术详情与高级工具" }));

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("read_offline_log_tail", {
        input: { source: "auto", maxLines: 60, redactPaths: true },
      });
    });
    expect(await screen.findByText(/local proxy refused/)).toBeTruthy();
    expect(screen.getByText(/退出码：0/)).toBeTruthy();

    // Clear quarantined version and verify runtime_info refresh.
    const clearBtn = screen.getByRole("button", { name: /解除版本隔离/ });
    fireEvent.click(clearBtn);
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("runtime_clear_quarantined_version", { version: "1.2.4" });
    });
    expect(desktop.getRuntimeInfo).toHaveBeenCalledTimes(2);

    // Switch to direct proxy offline and restart managed runtime.
    fireEvent.click(screen.getByRole("button", { name: "切回直连并重启" }));
    await waitFor(() => {
      expect(desktop.proxySaveConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          restartGateway: false,
          config: expect.objectContaining({ mode: "direct" }),
        }),
      );
    });
    await waitFor(() => expect(desktop.startManagedRuntime).toHaveBeenCalledOnce());
  });

  it("opens AI prompt preview modal and syncs hide-paths toggle", async () => {
    setupDesktop();

    render(
      <MemoryRouter>
        <PeRescueHome />
      </MemoryRouter>,
    );

    await waitFor(() => expect(invoke).toHaveBeenCalledWith("inspect_config_yaml", {}));

    fireEvent.click(screen.getByRole("button", { name: "预览内容" }));
    expect(await screen.findByText(/# 本机排查说明/)).toBeTruthy();

    fireEvent.click(screen.getByLabelText("同时隐藏我的电脑文件夹路径"));
    expect(await screen.findByText(/# 全脱敏排查说明/)).toBeTruthy();
  });

  it("auto-repairs unreachable manual proxy before retrying managed runtime start", async () => {
    const { desktop } = setupDesktop({ proxyMode: "manual" });

    render(
      <MemoryRouter>
        <PeRescueHome />
      </MemoryRouter>,
    );

    await waitFor(() => expect(invoke).toHaveBeenCalledWith("inspect_config_yaml", {}));

    fireEvent.click(screen.getByRole("button", { name: "自动修复并重新打开" }));
    await waitFor(() => {
      expect(desktop.proxySaveConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          restartGateway: false,
          config: expect.objectContaining({ mode: "direct" }),
        }),
      );
    });
    await waitFor(() => expect(desktop.startManagedRuntime).toHaveBeenCalledOnce());
  });

  it("shows targeted rollback card when supervisor is paused and refreshes gateway without restarting stable runtime (P1-2)", async () => {
    const { desktop } = setupDesktop({
      runtimeInfo: { ...baseRuntimeInfo, supervisorPaused: true },
    });

    render(
      <MemoryRouter>
        <PeRescueHome />
      </MemoryRouter>,
    );

    expect(await screen.findByRole("heading", { name: /退回上一稳定版本/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "退回上一稳定版本并打开" }));
    await waitFor(() => expect(desktop.rollbackRuntime).toHaveBeenCalledOnce());
    await waitFor(() => expect(desktop.refreshGatewayUrl).toHaveBeenCalledOnce());
    // Rust runtime_rollback already starts the stable kernel; do not double-kill/restart it.
    expect(desktop.startManagedRuntime).not.toHaveBeenCalled();
  });

  it("starts runtime after offline softwareUpdateRollback when kernel is not yet running (P1-2)", async () => {
    const { desktop } = setupDesktop({
      runtimeInfo: { ...baseRuntimeInfo, supervisorPaused: true },
      useOfflineSoftwareRollback: true,
      rollbackMarksReady: false,
    });

    render(
      <MemoryRouter>
        <PeRescueHome />
      </MemoryRouter>,
    );

    expect(await screen.findByRole("heading", { name: /退回上一稳定版本/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "退回上一稳定版本并打开" }));
    await waitFor(() => expect(desktop.softwareUpdateRollback).toHaveBeenCalledWith("runtime"));
    await waitFor(() => expect(desktop.startManagedRuntime).toHaveBeenCalledOnce());
    await waitFor(() => expect(desktop.refreshGatewayUrl).toHaveBeenCalled());
  });

  it("syncs gateway URL and credentials via refreshGatewayUrl on offline start and reinstall (P1-2)", async () => {
    const { desktop } = setupDesktop({
      recoveryReason: "managed-runtime-offline",
    });

    render(
      <MemoryRouter>
        <PeRescueHome mode="offline" />
      </MemoryRouter>,
    );

    await waitFor(() => expect(invoke).toHaveBeenCalledWith("inspect_config_yaml", {}));
    fireEvent.click(screen.getByRole("button", { name: "重新打开 Hermes" }));
    await waitFor(() => expect(desktop.startManagedRuntime).toHaveBeenCalledOnce());
    await waitFor(() => expect(desktop.refreshGatewayUrl).toHaveBeenCalledOnce());

    cleanup();
    const { desktop: desktop2 } = setupDesktop({
      recoveryReason: "managed-backend-unreachable",
    });
    render(
      <MemoryRouter>
        <PeRescueHome mode="failure" />
      </MemoryRouter>,
    );
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("inspect_config_yaml", {}));
    fireEvent.click(screen.getByRole("button", { name: "查看技术详情与高级工具" }));
    fireEvent.click(await screen.findByRole("button", { name: "重新安装运行组件" }));
    await waitFor(() => expect(desktop2.reinstallManagedRuntime).toHaveBeenCalledOnce());
    await waitFor(() => expect(desktop2.refreshGatewayUrl).toHaveBeenCalledOnce());
  });

  it("hides targeted rollback card and disables advanced rollback button when no valid rollback candidate exists (P2-1)", async () => {
    setupDesktop({
      runtimeInfo: {
        ...baseRuntimeInfo,
        supervisorPaused: true,
        current: { ...baseRuntimeInfo.current, runtimeVersion: "1.2.4", previousRuntimeVersion: "1.2.4" },
        lastGood: { ...baseRuntimeInfo.lastGood, runtimeVersion: "1.2.4" },
      },
    });

    render(
      <MemoryRouter>
        <PeRescueHome />
      </MemoryRouter>,
    );

    await waitFor(() => expect(invoke).toHaveBeenCalledWith("inspect_config_yaml", {}));
    expect(screen.queryByRole("heading", { name: /退回上一稳定版本/ })).toBeNull();
    expect(screen.getByText("聊天记录与记忆安全保留")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "查看技术详情与高级工具" }));
    const rollbackBtn = await screen.findByRole<HTMLButtonElement>("button", { name: "回退到上一稳定版本" });
    expect(rollbackBtn.disabled).toBe(true);
  });

  it("clears current or latest quarantined version instead of badVersions[0] during auto-repair (P2-2)", async () => {
    setupDesktop({
      proxyMode: "direct",
      runtimeInfo: {
        ...baseRuntimeInfo,
        supervisorPaused: true,
        current: { ...baseRuntimeInfo.current, runtimeVersion: "1.2.4", previousRuntimeVersion: "1.2.4" },
        lastGood: { ...baseRuntimeInfo.lastGood, runtimeVersion: "1.2.4" },
        badVersions: [
          { runtimeVersion: "1.2.0", quarantinedAt: "2026-12-28T00:00:00Z", reason: "old" },
          { runtimeVersion: "1.2.4", quarantinedAt: "2026-12-31T00:00:00Z", reason: "current" },
        ],
      },
    });

    render(
      <MemoryRouter>
        <PeRescueHome />
      </MemoryRouter>,
    );

    await waitFor(() => expect(invoke).toHaveBeenCalledWith("inspect_config_yaml", {}));
    fireEvent.click(screen.getByRole("button", { name: "自动修复并重新打开" }));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("runtime_clear_quarantined_version", { version: "1.2.4" });
    });
  });
});
