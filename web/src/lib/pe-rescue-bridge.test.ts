// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildExternalAiRescuePrompt,
  clearPeColdStartContext,
  clearQuarantinedRuntimeVersion,
  consumeForcePeFlag,
  copyTextToClipboard,
  FORCE_PE_SESSION_KEY,
  getPeColdStartContext,
  inspectConfigYaml,
  markForcePeNextReload,
  parseRuntimeRecoveryInfo,
  readOfflineLogTail,
  resetConfigYamlWithBackup,
  resolveQuarantinedVersionToClear,
  resolveRollbackCandidate,
  setPeColdStartContext,
} from "./pe-rescue-bridge";

const invoke = vi.hoisted(() => vi.fn());
const tauriWriteText = vi.hoisted(() => vi.fn(async (_text: string) => {}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: (text: string) => tauriWriteText(text),
}));

afterEach(() => {
  invoke.mockReset();
  tauriWriteText.mockReset().mockResolvedValue(undefined);
  clearPeColdStartContext();
  window.sessionStorage.clear();
  delete window.__TAURI_INTERNALS__;
  delete window.__HERMES_RUNTIME__;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("pe-rescue-bridge IPC contract", () => {
  it("invokes read_offline_log_tail with wrapped input and validates response", async () => {
    invoke.mockResolvedValue({
      ok: true,
      source: "gateway",
      fileName: "gateway.log",
      displayPath: "<HOME>/.hermes/logs/gateway.log",
      lineCount: 2,
      truncated: false,
      content: "line1\nline2",
      updatedAt: "2026-12-31T04:30:00Z",
    });

    const result = await readOfflineLogTail({ source: "auto", maxLines: 60, redactPaths: true });

    expect(invoke).toHaveBeenCalledWith("read_offline_log_tail", {
      input: { source: "auto", maxLines: 60, redactPaths: true },
    });
    expect(result.fileName).toBe("gateway.log");
    expect(result.lineCount).toBe(2);
  });

  it("invokes inspect_config_yaml with empty object and parses syntax details", async () => {
    invoke.mockResolvedValue({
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
    });

    const result = await inspectConfigYaml();

    expect(invoke).toHaveBeenCalledWith("inspect_config_yaml", {});
    expect(result.configValid).toBe(false);
    expect(result.errorLine).toBe(42);
    expect(result.errorContext).toHaveLength(2);
  });

  it("invokes reset_config_yaml_with_backup with empty object and validates preserved items", async () => {
    invoke.mockResolvedValue({
      ok: true,
      backupFileName: "config.yaml.bak.20261231-1230",
      backupPath: "/Users/demo/.hermes/config.yaml.bak.20261231-1230",
      configPath: "/Users/demo/.hermes/config.yaml",
      preservedItems: ["state.db", "memory", "skills", ".env", "profiles"],
    });

    const result = await resetConfigYamlWithBackup();

    expect(invoke).toHaveBeenCalledWith("reset_config_yaml_with_backup", {});
    expect(result.backupFileName).toBe("config.yaml.bak.20261231-1230");
    expect(result.preservedItems).toEqual(["state.db", "memory", "skills", ".env", "profiles"]);
  });

  it.each(["local_agent", "redacted_share"] as const)(
    "invokes build_external_ai_rescue_prompt with mode=%s and optional frontendError",
    async (mode) => {
      invoke.mockResolvedValue({
        mode,
        prompt: `# 排障说明 (${mode})`,
        charCount: 18,
        pathsPreserved: mode === "local_agent",
        logLinesIncluded: 12,
        configHasError: false,
      });

      const result = await buildExternalAiRescuePrompt({
        mode,
        frontendError: "主界面加载失败",
        logLines: 60,
      });

      expect(invoke).toHaveBeenCalledWith("build_external_ai_rescue_prompt", {
        input: { mode, frontendError: "主界面加载失败", logLines: 60 },
      });
      expect(result.mode).toBe(mode);
      expect(result.pathsPreserved).toBe(mode === "local_agent");
    },
  );

  it("invokes runtime_clear_quarantined_version with top-level version (no input wrapper)", async () => {
    invoke.mockResolvedValue(null);

    const result = await clearQuarantinedRuntimeVersion("1.2.4");

    expect(invoke).toHaveBeenCalledWith("runtime_clear_quarantined_version", { version: "1.2.4" });
    expect(result).toBeNull();
  });

  it("rejects blank quarantined version before calling invoke", async () => {
    await expect(clearQuarantinedRuntimeVersion("   ")).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("pe-rescue-bridge cold-start context & recovery defaults", () => {
  it("stores and clears structured cold-start failure context", () => {
    expect(getPeColdStartContext()).toBeNull();
    setPeColdStartContext({
      summary: "托管网关退出",
      frontendError: "gateway exited",
      stage: "waiting-gateway",
      exitCode: 0,
    });
    expect(getPeColdStartContext()).toEqual({
      summary: "托管网关退出",
      frontendError: "gateway exited",
      stage: "waiting-gateway",
      exitCode: 0,
    });
    clearPeColdStartContext();
    expect(getPeColdStartContext()).toBeNull();
  });

  it("sets and consumes force-PE flag once via sessionStorage", () => {
    expect(consumeForcePeFlag()).toBe(false);
    markForcePeNextReload();
    expect(window.sessionStorage.getItem(FORCE_PE_SESSION_KEY)).toBe("1");
    expect(consumeForcePeFlag()).toBe(true);
    expect(consumeForcePeFlag()).toBe(false);
  });

  it("fills recovery defaults while preserving exit code 0", () => {
    expect(parseRuntimeRecoveryInfo({})).toEqual({
      badVersions: [],
      supervisorPaused: false,
      autoRestartCount: 0,
    });
    expect(parseRuntimeRecoveryInfo({ lastExitCode: 0, supervisorPaused: true })).toEqual({
      badVersions: [],
      supervisorPaused: true,
      autoRestartCount: 0,
      lastExitCode: 0,
    });
  });

  it("validates rollback candidates against current and quarantined versions (P2-1)", () => {
    const base = {
      mode: "managed",
      packaged: true,
      platform: "darwin",
      arch: "arm64",
      runtimeRoot: "/tmp/rt",
      currentRecordPath: "/tmp/rt/current.json",
      versionsDir: "/tmp/rt/versions",
      downloadsDir: "/tmp/rt/downloads",
      gatewayRuntimeDir: "/tmp/rt/gw",
      updatesConfigured: true,
      current: {
        schemaVersion: 1,
        runtimeVersion: "1.2.4",
        kernelVersion: "1.2.4",
        runtimeFlavor: "cn",
        runtimeRevision: 1,
        platform: "darwin",
        arch: "arm64",
        path: "/tmp/rt/versions/1.2.4",
        executablePath: "/tmp/rt/versions/1.2.4/hermes",
        source: "online",
        installedAt: "2026-12-30T00:00:00Z",
        previousRuntimeVersion: "1.2.2",
      },
      lastGood: {
        schemaVersion: 1,
        runtimeVersion: "1.2.3",
        kernelVersion: "1.2.3",
        runtimeFlavor: "cn",
        runtimeRevision: 1,
        platform: "darwin",
        arch: "arm64",
        promotedAt: "2026-12-29T00:00:00Z",
      },
      badVersions: [],
      supervisorPaused: true,
      autoRestartCount: 3,
    };

    // Prefers valid lastGood
    expect(resolveRollbackCandidate(base)).toEqual({ version: "1.2.3", source: "lastGood" });

    // Falls back to previousRuntimeVersion when lastGood === current
    expect(
      resolveRollbackCandidate({
        ...base,
        lastGood: { ...base.lastGood, runtimeVersion: "1.2.4" },
      }),
    ).toEqual({ version: "1.2.2", source: "previous" });

    // Falls back to previousRuntimeVersion when lastGood is quarantined
    expect(
      resolveRollbackCandidate({
        ...base,
        badVersions: [{ runtimeVersion: "1.2.3", quarantinedAt: "2026-12-31T00:00:00Z", reason: "crash" }],
      }),
    ).toEqual({ version: "1.2.2", source: "previous" });

    // Returns null when both lastGood and previousRuntimeVersion are unusable
    expect(
      resolveRollbackCandidate({
        ...base,
        lastGood: { ...base.lastGood, runtimeVersion: "1.2.4" },
        badVersions: [{ runtimeVersion: "1.2.2", quarantinedAt: "2026-12-31T00:00:00Z", reason: "crash" }],
      }),
    ).toBeNull();
  });

  it("selects current version or latest quarantined entry instead of badVersions[0] (P2-2)", () => {
    const info = {
      current: { runtimeVersion: "1.2.4" },
      badVersions: [
        { runtimeVersion: "1.2.1", quarantinedAt: "2026-12-28T00:00:00Z", reason: "old" },
        { runtimeVersion: "1.2.4", quarantinedAt: "2026-12-30T00:00:00Z", reason: "curr" },
        { runtimeVersion: "1.2.5", quarantinedAt: "2026-12-31T00:00:00Z", reason: "latest" },
      ],
    } as never;
    expect(resolveQuarantinedVersionToClear(info)).toBe("1.2.4");

    const nonMatching = {
      current: { runtimeVersion: "1.2.6" },
      badVersions: [
        { runtimeVersion: "1.2.1", quarantinedAt: "2026-12-28T00:00:00Z", reason: "old" },
        { runtimeVersion: "1.2.5", quarantinedAt: "2026-12-31T00:00:00Z", reason: "latest" },
      ],
    } as never;
    expect(resolveQuarantinedVersionToClear(nonMatching)).toBe("1.2.5");
  });
});

describe("pe-rescue-bridge copyTextToClipboard (P2-02)", () => {
  it("prefers @tauri-apps/plugin-clipboard-manager in Tauri runtime without invoking navigator.clipboard.writeText", async () => {
    window.__TAURI_INTERNALS__ = {};
    window.__HERMES_RUNTIME__ = { platform: "tauri" };
    const webWriteText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: webWriteText },
    });

    const ok = await copyTextToClipboard("pe-rescue-prompt");
    expect(ok).toBe(true);
    expect(tauriWriteText).toHaveBeenCalledTimes(1);
    expect(tauriWriteText).toHaveBeenCalledWith("pe-rescue-prompt");
    expect(webWriteText).not.toHaveBeenCalled();
  });

  it("falls back to navigator.clipboard.writeText when Tauri plugin fails and in browser mode", async () => {
    window.__TAURI_INTERNALS__ = {};
    tauriWriteText.mockRejectedValueOnce(new Error("plugin unavailable"));
    const webWriteText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: webWriteText },
    });

    expect(await copyTextToClipboard("fallback-1")).toBe(true);
    expect(tauriWriteText).toHaveBeenCalledTimes(1);
    expect(webWriteText).toHaveBeenCalledWith("fallback-1");

    delete window.__TAURI_INTERNALS__;
    window.__HERMES_RUNTIME__ = { platform: "web" };
    tauriWriteText.mockClear();
    webWriteText.mockClear();

    expect(await copyTextToClipboard("browser-only")).toBe(true);
    expect(tauriWriteText).not.toHaveBeenCalled();
    expect(webWriteText).toHaveBeenCalledWith("browser-only");
  });
});
